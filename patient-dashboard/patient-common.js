import {
  auth,
  db,
  onAuthStateChanged,
  signOut,
  doc,
  getDoc,
  collection,
  onSnapshot,
  updateDoc
} from "../admin-dashbaord/firebase.config.js";
import { writeBatch } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

export function showToast(message, type = "success") {
  let wrap = document.querySelector(".mv-toast-wrap");
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.className = "mv-toast-wrap";
    document.body.appendChild(wrap);
  }
  const icon =
    type === "success"
      ? "fa-circle-check text-success"
      : type === "error"
      ? "fa-circle-exclamation text-danger"
      : "fa-circle-info text-info";
  const toast = document.createElement("div");
  toast.className = `mv-toast ${type}`;
  toast.innerHTML = `<i class="fa-solid ${icon}"></i><span>${message}</span>`;
  wrap.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transition = "opacity 0.25s ease";
    setTimeout(() => toast.remove(), 260);
  }, 3200);
}

export function avatarUrl(name, bg = "e0f2fe", color = "0284c7") {
  return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || "Patient")}&background=${bg}&color=${color}&size=128`;
}

export function initPatientShell(onReady) {
  initShellUI();
  let bootstrappedUid = null;
  let verifyInFlight = false;

  async function verifyPatientSession() {
    if (verifyInFlight) return;
    verifyInFlight = true;
    document.body.style.display = "none";

    try {
      if (typeof auth.authStateReady === "function") {
        await auth.authStateReady();
      }
      const user = auth.currentUser;
      if (!user) {
        window.location.replace("../authi.html?role=PATIENT");
        return;
      }

      const userSnap = await getDoc(doc(db, "users", user.uid));
      const profile = userSnap.exists()
        ? userSnap.data()
        : { uid: user.uid, fullName: user.displayName || user.email.split("@")[0], email: user.email, role: "PATIENT" };

      const role = (profile.role || "PATIENT").toUpperCase().trim();
      if (role !== "PATIENT") {
        if (role === "ADMIN") window.location.replace("../admin-dashbaord/admin.html");
        else if (role === "DOCTOR") window.location.replace("../doctor-dashboard/doctor-dashboard.html");
        else {
          await signOut(auth);
          window.location.replace("../authi.html");
        }
        return;
      }

      document.body.style.display = "block";
      hydratePatientChrome(user, profile);

      if (bootstrappedUid !== user.uid) {
        bootstrappedUid = user.uid;
        initRealtimeNotifications(user, profile);
        if (typeof onReady === "function") {
          onReady(user, profile);
        }
      }
    } catch (err) {
      console.error("Patient auth check error:", err);
      window.location.replace("../authi.html?role=PATIENT");
    } finally {
      verifyInFlight = false;
    }
  }

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      document.body.style.display = "none";
      window.location.replace("../authi.html?role=PATIENT");
      return;
    }
    await verifyPatientSession();
  });

  window.addEventListener("pagehide", () => {
    document.body.style.display = "none";
  });

  window.addEventListener("pageshow", () => {
    verifyPatientSession();
  });
}

function hydratePatientChrome(user, profile) {
  const emailName = user.email ? user.email.split("@")[0] : "Patient";
  const fullName = (profile.fullName || user.displayName || emailName).trim();
  const photo = profile.photoURL || localStorage.getItem(`patientPic_${user.uid}`) || avatarUrl(fullName);
  const initials = fullName
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0].toUpperCase())
    .join("") || "PT";

  document.querySelectorAll(".js-pat-name").forEach((el) => (el.textContent = fullName));
  document.querySelectorAll(".js-pat-initials").forEach((el) => (el.textContent = initials));
  document.querySelectorAll(".js-pat-avatar").forEach((el) => (el.src = photo));

  const greetingEl = document.getElementById("greetingText");
  if (greetingEl) {
    const hr = new Date().getHours();
    const part = hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening";
    greetingEl.textContent = `${part}, ${fullName}`;
  }
}

function initShellUI() {
  const currentPage = window.location.pathname.split("/").pop() || "patient-dashboard.html";

  document.querySelectorAll(".sidebar .nav-link").forEach((link) => {
    const href = link.getAttribute("href");
    if (href && href.includes(currentPage)) {
      link.classList.add("active");
    } else if (!link.classList.contains("dropdown-toggle")) {
      link.classList.remove("active");
    }
  });

  document.querySelectorAll(".sidebar .sub-menu a").forEach((subLink) => {
    const href = subLink.getAttribute("href");
    if (href && href.includes(currentPage)) {
      subLink.style.color = "var(--accent-light-cyan, #4fe9ff)";
      subLink.style.fontWeight = "600";
      const parentDropdown = subLink.closest(".nav-item.dropdown");
      if (parentDropdown) parentDropdown.classList.add("show-dropdown");
    }
  });

  document.querySelectorAll(".sidebar .dropdown-toggle").forEach((toggle) => {
    toggle.addEventListener("click", (e) => {
      e.preventDefault();
      const parentDropdown = toggle.closest(".nav-item.dropdown");
      if (parentDropdown) parentDropdown.classList.toggle("show-dropdown");
    });
  });

  const sidebarEl = document.querySelector(".sidebar");
  const sidebarToggleBtn = document.getElementById("sidebarToggleBtn");
  const sidebarBackdrop = document.getElementById("sidebarBackdrop");
  const sidebarCollapseBtn = document.getElementById("sidebarCollapseBtn");

  if (sidebarEl && localStorage.getItem("sidebarCollapsed") === "true") {
    sidebarEl.classList.add("collapsed");
  }
  sidebarCollapseBtn?.addEventListener("click", () => {
    sidebarEl?.classList.toggle("collapsed");
    localStorage.setItem("sidebarCollapsed", sidebarEl?.classList.contains("collapsed"));
  });
  sidebarToggleBtn?.addEventListener("click", () => {
    const open = sidebarEl?.classList.toggle("sidebar-open");
    if (open) sidebarBackdrop?.classList.add("show");
    else sidebarBackdrop?.classList.remove("show");
  });
  sidebarBackdrop?.addEventListener("click", () => {
    sidebarEl?.classList.remove("sidebar-open");
    sidebarBackdrop?.classList.remove("show");
  });

  const themeToggle = document.getElementById("theme-toggle");
  if (localStorage.getItem("theme") === "dark") {
    document.body.classList.add("dark-theme");
    if (themeToggle) themeToggle.checked = true;
  }
  themeToggle?.addEventListener("change", () => {
    if (themeToggle.checked) {
      document.body.classList.add("dark-theme");
      localStorage.setItem("theme", "dark");
    } else {
      document.body.classList.remove("dark-theme");
      localStorage.setItem("theme", "light");
    }
  });

  const searchInput = document.querySelector(".header-search input");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      const term = e.target.value.toLowerCase().trim();
      document.querySelectorAll("table tbody tr").forEach((row) => {
        if (row.dataset.keepVisible === "true") return;
        const text = row.textContent.toLowerCase();
        row.style.display = !term || text.includes(term) ? "" : "none";
      });
      document.querySelectorAll(".searchable-card").forEach((card) => {
        const text = card.textContent.toLowerCase();
        card.style.display = !term || text.includes(term) ? "" : "none";
      });
    });
  }

  document.getElementById("logout-btn")?.addEventListener("click", async (e) => {
    e.preventDefault();
    try {
      await signOut(auth);
      window.location.replace("../authi.html?role=PATIENT");
    } catch (err) {
      showToast("Logout error: " + err.message, "error");
    }
  });
}

function toNotifMillis(val) {
  if (!val) return 0;
  if (typeof val.toMillis === "function") return val.toMillis();
  if (val.seconds) return val.seconds * 1000;
  const t = new Date(val).getTime();
  return isNaN(t) ? 0 : t;
}

function notifTimeAgo(val) {
  const ms = toNotifMillis(val);
  if (!ms) return "Just now";
  const secs = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (secs < 60) return "Just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ms).toLocaleDateString();
}

function escapeNotifHtml(str) {
  return String(str || "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}

const NOTIF_ICON_MAP = {
  appointment: { icon: "fa-calendar-check", bg: "#e0f2fe", color: "#0284c7" },
  message: { icon: "fa-comment-dots", bg: "#ede9fe", color: "#7c3aed" },
  report: { icon: "fa-file-medical", bg: "#dcfce7", color: "#16a34a" },
  alert: { icon: "fa-triangle-exclamation", bg: "#fee2e2", color: "#dc2626" },
  system: { icon: "fa-gear", bg: "#f1f5f9", color: "#475569" },
  default: { icon: "fa-bell", bg: "#e0f2fe", color: "#0284c7" }
};

function ensureAllNotifsModal() {
  let modalEl = document.getElementById("mvAllNotifsModal");
  if (!modalEl) {
    modalEl = document.createElement("div");
    modalEl.className = "modal fade";
    modalEl.id = "mvAllNotifsModal";
    modalEl.tabIndex = -1;
    modalEl.innerHTML = `
      <div class="modal-dialog modal-dialog-centered modal-lg modal-dialog-scrollable">
        <div class="modal-content border-0 rounded-4 shadow">
          <div class="modal-header border-bottom px-4 py-3">
            <h5 class="modal-title fw-bold mb-0"><i class="fa-regular fa-bell text-primary me-2"></i>All Notifications</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
          </div>
          <div class="modal-body p-3" id="mvAllNotifsBody">
            <div class="text-center text-muted py-4 small">Loading notifications...</div>
          </div>
          <div class="modal-footer border-top px-4 py-2 d-flex justify-content-between">
            <button type="button" class="btn btn-sm btn-outline-primary rounded-pill px-3" id="mvModalMarkAllRead">
              <i class="fa-solid fa-check-double me-1"></i>Mark All Read
            </button>
            <button type="button" class="btn btn-sm btn-light rounded-pill px-3" data-bs-dismiss="modal">Close</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(modalEl);
  }
  return modalEl;
}

function initRealtimeNotifications(user, profile) {
  const uid = user.uid;
  const userEmail = (user.email || "").toLowerCase();
  const patName = (profile?.fullName || user.displayName || "").toLowerCase().trim();
  const notifContainer = document.getElementById("notifContainer");
  const notifDot = document.querySelector(".notification-dot");
  if (!notifContainer) return;

  const menu = notifContainer.closest(".notif-dropdown-menu");
  if (menu) {
    let footer = menu.querySelector(".notif-footer");
    if (!footer) {
      footer = document.createElement("div");
      footer.className = "notif-footer text-center py-2 px-3 border-top bg-light";
      menu.appendChild(footer);
    }
    footer.innerHTML = `<a href="#" class="text-primary fw-medium fs-7 mv-view-all-notifs">View All Notifications</a>`;
  }

  let currentItems = [];
  const modalEl = ensureAllNotifsModal();

  const renderModalList = () => {
    const body = document.getElementById("mvAllNotifsBody");
    if (!body) return;
    if (currentItems.length === 0) {
      body.innerHTML = `<div class="text-center text-muted py-4 small">No notifications yet.</div>`;
      return;
    }
    body.innerHTML = currentItems
      .map((n) => {
        const cfg = NOTIF_ICON_MAP[n.type] || NOTIF_ICON_MAP.default;
        return `
          <div class="notif-dropdown-item ${n.read ? "" : "unread"} mb-1" data-id="${n.id}">
            <div class="notif-item-icon" style="background:${cfg.bg}; color:${cfg.color};">
              <i class="fa-solid ${cfg.icon}"></i>
            </div>
            <div class="notif-item-content">
              <div class="notif-item-title">${escapeNotifHtml(n.title || "Notification")}</div>
              ${n.message ? `<div class="notif-item-msg" style="-webkit-line-clamp:unset;display:block;">${escapeNotifHtml(n.message)}</div>` : ""}
              <div class="notif-item-time"><i class="fa-regular fa-clock me-1"></i>${notifTimeAgo(n.createdAt)}</div>
            </div>
            ${!n.read ? '<span class="notif-unread-dot" title="Unread"></span>' : '<span class="text-muted" style="font-size:11px;">Read</span>'}
          </div>`;
      })
      .join("");
  };

  document.addEventListener("click", (e) => {
    const viewAllLink = e.target.closest(".mv-view-all-notifs");
    if (!viewAllLink) return;
    e.preventDefault();
    renderModalList();
    if (typeof bootstrap !== "undefined") {
      bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
  });

  modalEl.addEventListener("click", async (e) => {
    const item = e.target.closest("[data-id]");
    if (item) {
      try {
        await updateDoc(doc(db, "notifications", item.dataset.id), { read: true });
      } catch (_) {}
    }
  });

  const markAllAction = async (e) => {
    if (e) e.preventDefault();
    const unread = currentItems.filter((i) => !i.read);
    if (!unread.length) return;
    try {
      for (let i = 0; i < unread.length; i += 400) {
        const batch = writeBatch(db);
        unread.slice(i, i + 400).forEach((n) => batch.update(doc(db, "notifications", n.id), { read: true }));
        await batch.commit();
      }
    } catch (_) {}
  };

  const modalMarkBtn = document.getElementById("mvModalMarkAllRead");
  if (modalMarkBtn) modalMarkBtn.onclick = markAllAction;

  const markAllBtn = document.getElementById("notifMarkAll");
  if (markAllBtn) markAllBtn.onclick = markAllAction;

  onSnapshot(collection(db, "notifications"), (snap) => {
    currentItems = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((n) => {
        if (n.targetRole && n.targetRole !== "PATIENT") return false;
        const hasSpecificPatient = Boolean(n.patientId || n.userId || n.patientEmail || n.patientName);
        if (!hasSpecificPatient) return n.targetRole === "PATIENT" || !n.targetRole;
        if (n.patientId && n.patientId === uid) return true;
        if (n.userId && n.userId === uid) return true;
        if (n.patientEmail && userEmail && n.patientEmail.toLowerCase() === userEmail) return true;
        if (n.patientName && patName.length >= 2) {
          const np = n.patientName.toLowerCase();
          return np.includes(patName) || patName.includes(np);
        }
        return false;
      })
      .sort((a, b) => toNotifMillis(b.createdAt) - toNotifMillis(a.createdAt));

    const unreadCount = currentItems.filter((i) => !i.read).length;
    if (notifDot) {
      if (unreadCount > 0) {
        notifDot.style.display = "flex";
        notifDot.classList.remove("hidden");
        notifDot.classList.add("has-count");
        notifDot.textContent = unreadCount > 9 ? "9+" : String(unreadCount);
      } else {
        notifDot.style.display = "none";
        notifDot.classList.add("hidden");
        notifDot.classList.remove("has-count");
        notifDot.textContent = "";
      }
    }

    const dropdownItems = currentItems.slice(0, 8);
    if (dropdownItems.length === 0) {
      notifContainer.innerHTML = `<div class="text-center text-muted py-4 small">No notifications yet.</div>`;
    } else {
      notifContainer.innerHTML = dropdownItems
        .map((n) => {
          const cfg = NOTIF_ICON_MAP[n.type] || NOTIF_ICON_MAP.default;
          return `
            <div class="notif-dropdown-item ${n.read ? "" : "unread"}" data-id="${n.id}">
              <div class="notif-item-icon" style="background:${cfg.bg}; color:${cfg.color};">
                <i class="fa-solid ${cfg.icon}"></i>
              </div>
              <div class="notif-item-content">
                <div class="notif-item-title">${escapeNotifHtml(n.title || "Notification")}</div>
                ${n.message ? `<div class="notif-item-msg">${escapeNotifHtml(n.message)}</div>` : ""}
                <div class="notif-item-time"><i class="fa-regular fa-clock me-1"></i>${notifTimeAgo(n.createdAt)}</div>
              </div>
              ${!n.read ? '<span class="notif-unread-dot" title="Unread"></span>' : ""}
            </div>`;
        })
        .join("");

      notifContainer.querySelectorAll(".notif-dropdown-item").forEach((el) => {
        el.addEventListener("click", async () => {
          try {
            await updateDoc(doc(db, "notifications", el.dataset.id), { read: true });
          } catch (_) {}
        });
      });
    }

    if (modalEl.classList.contains("show")) {
      renderModalList();
    }
  });
}
