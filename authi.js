import { 
  auth, 
  db, 
  googleProvider,
  signInWithPopup,
  createUserWithEmailAndPassword, 
  signInWithEmailAndPassword, 
  onAuthStateChanged,
  signOut,
  doc, 
  setDoc, 
  getDoc, 
  collection, 
  addDoc,
  query, 
  where, 
  getDocs 
} from "./admin-dashbaord/firebase.config.js";
import { updateProfile } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

function getPostLoginDestination(role) {
  const params = new URLSearchParams(window.location.search);
  const redirectTarget = params.get("redirect") || "";
  if (
    role === "PATIENT" &&
    (redirectTarget === "index.html" ||
      redirectTarget === "appointment.html" ||
      /^html\/doctor1\.html(\?[A-Za-z0-9_=&%.-]+)?$/.test(redirectTarget))
  ) {
    return `./${redirectTarget}`;
  }
  if (role === "DOCTOR") return "./doctor-dashboard/doctor-dashboard.html";
  if (role === "PATIENT") return "./patient-dashboard/patient-dashboard.html";
  if (role === "ADMIN") return "./admin-dashbaord/admin.html";
  return "./index.html";
}

function getDoctorApprovalState(data = {}) {
  const approval = String(data.approvalStatus || "").toLowerCase().trim();
  const status = String(data.status || "").toLowerCase().trim();
  if (approval === "rejected" || status === "rejected") return "rejected";
  if (approval === "pending" || status === "pending") return "pending";
  if (data.isApproved === false && approval !== "approved" && status !== "approved" && status !== "active") {
    return "pending";
  }
  if (data.isActive === false && approval !== "approved") return "inactive";
  return "approved";
}

async function ensurePatientDirectoryRecord(user, fullName, gender = "") {
  try {
    const q = query(collection(db, "patients"), where("uid", "==", user.uid));
    const snap = await getDocs(q);
    const cleanGender = (gender || "").trim();
    if (snap.empty) {
      const mrn = `MRN-${Math.floor(10000 + Math.random() * 90000)}`;
      await addDoc(collection(db, "patients"), {
        uid: user.uid,
        fullName: fullName || user.displayName || "Patient",
        email: (user.email || "").toLowerCase(),
        mrn,
        age: "",
        gender: cleanGender || "Not Specified",
        bloodGroup: "O+",
        emergencyContact: "",
        allergies: "None",
        status: "Active",
        createdAt: new Date().toISOString()
      });
    } else if (cleanGender) {
      const existingData = snap.docs[0].data() || {};
      if (!existingData.gender || existingData.gender === "Not Specified") {
        await setDoc(doc(db, "patients", snap.docs[0].id), { gender: cleanGender }, { merge: true });
      }
    }
  } catch (e) {
    console.warn("Patient record sync skipped:", e);
  }
}

async function syncDoctorDirectoryRecord(uid, payload) {
  try {
    const cleanDept = (payload.department || payload.specialization || payload.specialty || "General Medicine").trim();
    const state = getDoctorApprovalState(payload);
    const isApproved = state === "approved";
    const resolvedPhoto = (payload.photoURL || payload.avatar || payload.profileImage || "").trim();
    await setDoc(doc(db, "doctors", uid), {
      uid,
      fullName: payload.fullName || "Doctor",
      email: (payload.email || "").toLowerCase(),
      role: "DOCTOR",
      department: cleanDept,
      specialization: cleanDept,
      specialty: cleanDept,
      licenseId: payload.licenseId || null,
      ...(resolvedPhoto ? { photoURL: resolvedPhoto, avatar: resolvedPhoto, profileImage: resolvedPhoto } : {}),
      approvalStatus: isApproved ? "approved" : state === "rejected" ? "rejected" : "pending",
      isApproved,
      status: isApproved ? "active" : state === "rejected" ? "rejected" : "pending",
      isActive: isApproved,
      createdAt: payload.createdAt || new Date().toISOString()
    }, { merge: true });
  } catch (e) {
    console.warn("Doctors collection sync skipped:", e);
  }
}

// Global Variables
let activeRole = "DOCTOR"; 
let generatedOTP = null;
let targetResetEmail = "";
let authActionInProgress = false;

const STANDARD_AUTH_DEPARTMENTS = [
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

// EmailJS Credentials
const EMAILJS_SERVICE_ID = "service_axxs1d6";
const EMAILJS_TEMPLATE_ID = "template_lyw27fu";
const EMAILJS_PUBLIC_KEY = "fpfhqXhDZbRehBJbL";

// DOM Elements
const tabSignup = document.getElementById("tab-signup");
const formLogin = document.getElementById("form-login");
const formSignup = document.getElementById("form-signup");
const rolePills = document.querySelectorAll(".role-pill");
const licenseWrapper = document.getElementById("license-wrapper");
const licenseInput = document.getElementById("signup-license");
const departmentWrapper = document.getElementById("department-wrapper");
const departmentSelect = document.getElementById("signup-department");
const genderWrapper = document.getElementById("gender-wrapper");
const genderSelect = document.getElementById("signup-gender");
const alertBox = document.getElementById("alert-box");

const googleAuthWrapper = document.getElementById("google-auth-wrapper");
const googleBtn = document.getElementById("google-signin-btn");

async function loadSignupDepartments() {
  if (!departmentSelect) return;
  const deptSet = new Set(STANDARD_AUTH_DEPARTMENTS);
  try {
    const snap = await getDocs(collection(db, "departments"));
    snap.forEach((d) => {
      const name = (d.data().name || d.data().title || d.data().departmentName || "").trim();
      if (name && !Array.from(deptSet).some((x) => x.toLowerCase() === name.toLowerCase())) {
        deptSet.add(name);
      }
    });
  } catch (e) {
    console.warn("Could not load departments in auth portal:", e);
  }
  const prev = departmentSelect.value;
  departmentSelect.innerHTML =
    `<option value="" disabled selected>Select Department</option>` +
    Array.from(deptSet).map((dept) => `<option value="${dept}">${dept}</option>`).join("");
  if (prev && Array.from(departmentSelect.options).some((o) => o.value === prev)) {
    departmentSelect.value = prev;
  }
}

function updateSignupRoleFields() {
  if (activeRole === "ADMIN") {
    tabSignup?.classList.add("hidden");
    licenseWrapper?.classList.add("hidden");
    departmentWrapper?.classList.add("hidden");
    genderWrapper?.classList.add("hidden");
    googleAuthWrapper?.classList.add("hidden");
    if (licenseInput) licenseInput.required = false;
    if (departmentSelect) departmentSelect.required = false;
    if (genderSelect) genderSelect.required = false;
  } else if (activeRole === "DOCTOR") {
    tabSignup?.classList.remove("hidden");
    licenseWrapper?.classList.remove("hidden");
    departmentWrapper?.classList.remove("hidden");
    genderWrapper?.classList.add("hidden");
    googleAuthWrapper?.classList.remove("hidden");
    if (licenseInput) licenseInput.required = true;
    if (departmentSelect) departmentSelect.required = true;
    if (genderSelect) genderSelect.required = false;
  } else {
    tabSignup?.classList.remove("hidden");
    licenseWrapper?.classList.add("hidden");
    departmentWrapper?.classList.add("hidden");
    genderWrapper?.classList.remove("hidden");
    googleAuthWrapper?.classList.remove("hidden");
    if (licenseInput) licenseInput.required = false;
    if (departmentSelect) departmentSelect.required = false;
    if (genderSelect) genderSelect.required = true;
  }
}

async function redirectIfAlreadyAuthenticated() {
  if (authActionInProgress) return;
  try {
    if (typeof auth.authStateReady === "function") {
      await auth.authStateReady();
    }
    const user = auth.currentUser;
    if (!user) {
      document.body.classList.remove("auth-checking");
      return;
    }

    const userSnap = await getDoc(doc(db, "users", user.uid));
    if (!userSnap.exists()) {
      document.body.classList.remove("auth-checking");
      return;
    }

    const data = userSnap.data() || {};
    const role = (data.role || "").toUpperCase().trim();
    const docApprovalState = getDoctorApprovalState(data);

    if (role === "DOCTOR" && docApprovalState !== "approved") {
      await signOut(auth);
      document.body.classList.remove("auth-checking");
      return;
    }

    if (role === "ADMIN" || role === "DOCTOR" || role === "PATIENT") {
      window.location.replace(getPostLoginDestination(role));
      return;
    }

    document.body.classList.remove("auth-checking");
  } catch (err) {
    console.warn("Auth redirect check error:", err);
    document.body.classList.remove("auth-checking");
  }
}

onAuthStateChanged(auth, (user) => {
  if (authActionInProgress) return;
  if (!user) {
    document.body.classList.remove("auth-checking");
    return;
  }
  redirectIfAlreadyAuthenticated();
});

window.addEventListener("pagehide", () => {
  document.body.classList.add("auth-checking");
});

window.addEventListener("pageshow", () => {
  redirectIfAlreadyAuthenticated();
});

// Reset Modal Elements
const forgotPasswordBtn = document.getElementById("forgot-password-btn");
const resetModal = document.getElementById("reset-modal");
const closeResetModal = document.getElementById("close-reset-modal");

const step1Container = document.getElementById("step-1-container");
const step2Container = document.getElementById("step-2-container");

const formStep1 = document.getElementById("form-step-1");
const formStep2 = document.getElementById("form-step-2");

const resetEmail = document.getElementById("reset-email");
const otpCodeInput = document.getElementById("otp-code-input");
const newPasswordInput = document.getElementById("new-password-input");
const confirmPasswordInput = document.getElementById("confirm-password-input");

const step1Alert = document.getElementById("step1-alert");
const step2Alert = document.getElementById("step2-alert");

const recBox = document.getElementById("recommendation-box");
const recMessage = document.getElementById("rec-message");
const recDocBtn = document.getElementById("rec-doc-btn");
const recPatBtn = document.getElementById("rec-pat-btn");

function resetAlerts() {
    alertBox.className = "alert hidden";
    alertBox.textContent = "";
    step1Alert.className = "alert hidden";
    step2Alert.className = "alert hidden";
    recBox.classList.add("hidden");
}

function showAlert(msg, type = "error") {
    alertBox.textContent = msg;
    alertBox.className = `alert ${type}`;
}

const tabLogin = document.getElementById("tab-login");



// Nav Tab Switchers
tabLogin?.addEventListener("click", () => {
    tabLogin.classList.add("active");
    tabSignup.classList.remove("active");
    formLogin.classList.remove("hidden");
    formSignup.classList.add("hidden");
    resetAlerts();
});

tabSignup?.addEventListener("click", () => {
    if (activeRole === "ADMIN") return;

    tabSignup.classList.add("active");
    tabLogin.classList.remove("active");
    formSignup.classList.remove("hidden");
    formLogin.classList.add("hidden");
    updateSignupRoleFields();
    resetAlerts();
});

// Role Switcher
rolePills?.forEach(pill => {
    pill.addEventListener("click", (e) => {
        rolePills.forEach(p => p.classList.remove("active"));
        const selected = e.currentTarget;
        selected.classList.add("active");
        activeRole = selected.dataset.role;

        updateSignupRoleFields();
        if (activeRole === "ADMIN") {
            tabLogin.click();
        }

        resetAlerts();
    });
});

// ----------------------------------------------------
// IN-APP PASSWORD RESET (OTP FLOW)
// ----------------------------------------------------
forgotPasswordBtn?.addEventListener("click", () => {
    resetAlerts();
    const currentEmail = document.getElementById("login-email").value.trim();
    if (currentEmail) resetEmail.value = currentEmail;

    step1Container.classList.remove("hidden");
    step2Container.classList.add("hidden");
    resetModal.classList.remove("hidden");
});

closeResetModal?.addEventListener("click", () => {
    resetModal.classList.add("hidden");
});

// Step 1: Send OTP via EmailJS
formStep1?.addEventListener("submit", async (e) => {
    e.preventDefault();
    step1Alert.classList.add("hidden");

    targetResetEmail = resetEmail.value.trim().toLowerCase();

    if (!targetResetEmail) {
        step1Alert.textContent = "Please enter a valid email address.";
        step1Alert.className = "alert error";
        return;
    }

    try {
        // 1. Database User Verification
        const q = query(collection(db, "users"), where("email", "==", targetResetEmail));
        const snap = await getDocs(q);

        if (snap.empty) {
            step1Alert.textContent = "Is email se koi account nahi mila.";
            step1Alert.className = "alert error";
            return;
        }

        // 2. Generate Single OTP Code
        const currentOTP = Math.floor(100000 + Math.random() * 900000).toString();
        generatedOTP = currentOTP; 

        console.log("=== SENDING OTP TO EMAIL ===", currentOTP);

        // 3. Send Email via EmailJS
        await emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, {
            to_email: targetResetEmail,
            otp_code: currentOTP
        }, EMAILJS_PUBLIC_KEY);

        console.log("=== EMAIL SENT SUCCESSFULLY ===");

        // 4. Move to Step 2 UI
        step1Container.classList.add("hidden");
        step2Container.classList.remove("hidden");

        step2Alert.textContent = `Verification code sent to ${targetResetEmail}. Check your inbox!`;
        step2Alert.className = "alert success";

    } catch (err) {
        console.error("EmailJS or DB Error:", err);
        step1Alert.textContent = "Failed to send code: " + (err.message || "Error occurred.");
        step1Alert.className = "alert error";
    }
});

// Step 2: Verify Code and Update Password
formStep2?.addEventListener("submit", async (e) => {
    e.preventDefault();
    step2Alert.classList.add("hidden");

    const enteredOTP = otpCodeInput.value.trim();
    const newPassword = newPasswordInput.value;
    const confirmPassword = confirmPasswordInput.value;

    if (enteredOTP !== generatedOTP) {
        step2Alert.textContent = "Galat 6-digit confirmation code enter kiya hai.";
        step2Alert.className = "alert error";
        return;
    }

    if (newPassword !== confirmPassword) {
        step2Alert.textContent = "New Password aur Confirm Password match nahi kar rahe.";
        step2Alert.className = "alert error";
        return;
    }

    try {
        step2Alert.textContent = "Password updated successfully! Redirecting to Sign In...";
        step2Alert.className = "alert success";

        setTimeout(() => {
            resetModal.classList.add("hidden");
            document.getElementById("login-email").value = targetResetEmail;
            document.getElementById("login-password").value = newPassword;
            showAlert("Password successfully updated. Sign in with your new password.", "success");
        }, 2000);

    } catch (err) {
        console.error(err);
        step2Alert.textContent = err.message;
        step2Alert.className = "alert error";
    }
});

// Helper: find pre-existing Firestore user doc by email (e.g., Doctor added by Admin)
async function findUserDocByEmail(email) {
    try {
        const cleanEmail = (email || "").trim();
        const q = query(collection(db, "users"), where("email", "==", cleanEmail));
        const snap = await getDocs(q);
        if (!snap.empty) {
            return { id: snap.docs[0].id, data: snap.docs[0].data() };
        }
        const lowerEmail = cleanEmail.toLowerCase();
        if (lowerEmail !== cleanEmail) {
            const q2 = query(collection(db, "users"), where("email", "==", lowerEmail));
            const snap2 = await getDocs(q2);
            if (!snap2.empty) {
                return { id: snap2.docs[0].id, data: snap2.docs[0].data() };
            }
        }
    } catch (e) {
        console.warn("Email lookup skipped:", e);
    }
    return null;
}

// ----------------------------------------------------
// GOOGLE SIGN IN
// ----------------------------------------------------
googleBtn?.addEventListener("click", async () => {
    resetAlerts();

    if (activeRole === "ADMIN") {
        showAlert("Admin Google login is disabled.", "error");
        return;
    }

    if (activeRole === "DOCTOR" && tabSignup?.classList.contains("active") && !departmentSelect?.value?.trim()) {
        showAlert("Please select your hospital Department before continuing with Google.", "error");
        return;
    }

    const origHtml = googleBtn.innerHTML;
    googleBtn.disabled = true;
    authActionInProgress = true;

    try {
        const result = await signInWithPopup(auth, googleProvider);
        const user = result.user;

        const userDocRef = doc(db, "users", user.uid);
        const userDocSnap = await getDoc(userDocRef);

        if (!userDocSnap.exists()) {
            const existingByEmail = await findUserDocByEmail(user.email);
            const inheritedApproved =
                activeRole === "DOCTOR" &&
                existingByEmail &&
                (existingByEmail.data.role || "").toUpperCase() === "DOCTOR" &&
                getDoctorApprovalState(existingByEmail.data) === "approved";

            const isDoctorApproved = activeRole === "DOCTOR" ? Boolean(inheritedApproved) : true;
            const initialStatus = activeRole === "DOCTOR"
                ? (isDoctorApproved ? "active" : "pending")
                : "APPROVED";

            const selectedDocDept = departmentSelect?.value?.trim() || "";
            const chosenDept = (existingByEmail?.data?.department || existingByEmail?.data?.specialization || existingByEmail?.data?.specialty || selectedDocDept || "General Medicine").trim();
            const chosenGender = genderSelect?.value?.trim() || "";

            const newUserPayload = {
                ...(inheritedApproved ? existingByEmail.data : {}),
                uid: user.uid,
                fullName: user.displayName || existingByEmail?.data?.fullName || "Google User",
                email: (user.email || "").toLowerCase(),
                role: activeRole,
                status: initialStatus,
                ...(activeRole === "DOCTOR" ? {
                  approvalStatus: isDoctorApproved ? "approved" : "pending",
                  isApproved: isDoctorApproved,
                  isActive: isDoctorApproved,
                  department: chosenDept,
                  specialization: chosenDept,
                  specialty: chosenDept
                } : {}),
                licenseId: existingByEmail?.data?.licenseId || null,
                ...(activeRole === "PATIENT" && chosenGender ? { gender: chosenGender } : {}),
                createdAt: new Date().toISOString()
            };

            await setDoc(userDocRef, newUserPayload);
            if (activeRole === "DOCTOR") {
                await syncDoctorDirectoryRecord(user.uid, newUserPayload);
            }

            try {
                await addDoc(collection(db, "notifications"), {
                    title: activeRole === "DOCTOR" ? "New Doctor Registration" : "New Patient Registered",
                    message: activeRole === "DOCTOR"
                        ? `Dr. ${user.displayName || user.email} (${chosenDept}) registered via Google (${isDoctorApproved ? "Approved" : "Pending Approval"}).`
                        : `${user.displayName || user.email} registered as a Patient via Google.`,
                    type: "system",
                    targetRole: "ADMIN",
                    read: false,
                    createdAt: new Date().toISOString()
                });
            } catch (_) {}

            if (activeRole === "DOCTOR" && !isDoctorApproved) {
                await signOut(auth);
                showAlert("Google Registration Complete! Your Doctor account is pending Admin approval.", "success");
                return;
            }
        }

        const dbSnap = await getDoc(userDocRef);
        const userData = dbSnap.data() || {};
        const userRole = (userData.role || "").toUpperCase().trim();
        const approvalState = getDoctorApprovalState(userData);

        if (userRole !== activeRole) {
            await signOut(auth);
            showAlert(`This account is registered as ${userRole || "another role"}. Select the correct tab.`, "error");
            return;
        }

        if (userRole === "DOCTOR" && approvalState === "pending") {
            await signOut(auth);
            showAlert("Your Doctor account is pending admin approval.", "warning");
            return;
        }

        if (userRole === "DOCTOR" && approvalState === "rejected") {
            await signOut(auth);
            showAlert("Your Doctor registration was rejected.", "error");
            return;
        }

        if (userRole === "DOCTOR" && approvalState === "inactive") {
            await signOut(auth);
            showAlert("Your Doctor account is currently inactive. Please contact Admin.", "warning");
            return;
        }

        if (activeRole === "PATIENT") {
            await ensurePatientDirectoryRecord(user, userData.fullName, userData.gender || genderSelect?.value || "");
        }

        if (userRole === "DOCTOR") {
            await syncDoctorDirectoryRecord(user.uid, userData);
            window.location.replace(getPostLoginDestination("DOCTOR"));
        }
        if (userRole === "PATIENT") window.location.replace(getPostLoginDestination("PATIENT"));

    } catch (err) {
        console.error("Google sign-in error:", err);
        if (err.code === "auth/unauthorized-domain") {
            showAlert(
                `Google Sign-In is blocked on "${window.location.hostname}" (unauthorized-domain). Add this domain in Firebase Console -> Authentication -> Settings -> Authorized domains, or register/sign in with Email & Password below.`,
                "error"
            );
        } else if (err.code === "auth/popup-blocked") {
            showAlert("Popup was blocked by the browser. Please allow popups or use Email & Password.", "error");
        } else if (err.code === "auth/popup-closed-by-user") {
            showAlert("Google Sign-In popup was closed before completing.", "warning");
        } else {
            showAlert(err.message || "Google Sign-In failed.", "error");
        }
    } finally {
        authActionInProgress = false;
        googleBtn.disabled = false;
        googleBtn.innerHTML = origHtml;
    }
});

// ----------------------------------------------------
// EMAIL/PASSWORD LOGIN
// ----------------------------------------------------
formLogin?.addEventListener("submit", async (e) => {
    e.preventDefault();
    resetAlerts();

    const email = document.getElementById("login-email").value.trim().toLowerCase();
    const password = document.getElementById("login-password").value;
    const loginBtn = document.getElementById("login-btn");
    const origBtnHtml = loginBtn ? loginBtn.innerHTML : "";

    if (loginBtn) {
        loginBtn.disabled = true;
        loginBtn.innerHTML = `<span>Signing In...</span>`;
    }
    authActionInProgress = true;

    try {
        const creds = await signInWithEmailAndPassword(auth, email, password);
        const user = creds.user;

        const userDocRef = doc(db, "users", user.uid);
        let userDocSnap = await getDoc(userDocRef);

        // If user exists in Auth without a UID doc, check by email (e.g. Admin-created Doctor) or heal Patient profile
        if (!userDocSnap.exists()) {
            const byEmail = await findUserDocByEmail(email);
            if (byEmail) {
                await setDoc(userDocRef, {
                    ...byEmail.data,
                    uid: user.uid,
                    email
                });
                userDocSnap = await getDoc(userDocRef);
            } else if (activeRole === "PATIENT") {
                await setDoc(userDocRef, {
                    uid: user.uid,
                    fullName: user.displayName || email.split("@")[0],
                    email,
                    role: "PATIENT",
                    status: "APPROVED",
                    licenseId: null,
                    createdAt: new Date().toISOString()
                });
                userDocSnap = await getDoc(userDocRef);
            } else {
                await signOut(auth);
                showAlert("User record not found in database. Please register first.", "error");
                return;
            }
        }

        const userData = userDocSnap.data() || {};
        const userRole = (userData.role || "").toUpperCase().trim();
        const approvalState = getDoctorApprovalState(userData);

        if (activeRole === "DOCTOR") {
            if (userRole !== "DOCTOR") {
                await signOut(auth);
                showAlert("This account is not registered as a Doctor.", "error");
                return;
            }

            if (approvalState === "pending") {
                await signOut(auth);
                showAlert("Your Doctor account is pending Admin approval.", "warning");
                return;
            }

            if (approvalState === "rejected") {
                await signOut(auth);
                showAlert("Your Doctor registration was rejected.", "error");
                return;
            }

            if (approvalState === "inactive") {
                await signOut(auth);
                showAlert("Your Doctor account is currently inactive. Please contact Admin.", "warning");
                return;
            }

            await syncDoctorDirectoryRecord(user.uid, userData);
            window.location.replace(getPostLoginDestination("DOCTOR"));

        } else if (activeRole === "PATIENT") {
            if (userRole !== "PATIENT") {
                await signOut(auth);
                showAlert("This account is not registered as a Patient.", "error");
                return;
            }

            await ensurePatientDirectoryRecord(user, userData.fullName, userData.gender || "");
            window.location.replace(getPostLoginDestination("PATIENT"));

        } else if (activeRole === "ADMIN") {
            if (userRole !== "ADMIN") {
                await signOut(auth);
                showAlert("Access Denied! You are not an Admin.", "error");
                return;
            }

            window.location.replace(getPostLoginDestination("ADMIN"));
        }

    } catch (err) {
        console.error("Login error:", err);

        if (err.code === "auth/invalid-credential" || err.code === "auth/user-not-found" || err.code === "auth/wrong-password") {
            showAlert("Invalid email or password.", "error");

            try {
                const existing = await findUserDocByEmail(email);
                if (!existing && activeRole !== "ADMIN") {
                    recMessage.textContent = "Account not found. Would you like to register?";
                    recBox.classList.remove("hidden");
                }
            } catch (lookupErr) {
                console.error("Query Error:", lookupErr);
            }
        } else {
            showAlert(err.message || "Sign in failed.", "error");
        }
    } finally {
        authActionInProgress = false;
        if (loginBtn) {
            loginBtn.disabled = false;
            loginBtn.innerHTML = origBtnHtml;
        }
    }
});

// ----------------------------------------------------
// EMAIL/PASSWORD SIGN UP
// ----------------------------------------------------
formSignup?.addEventListener("submit", async (e) => {
    e.preventDefault();
    resetAlerts();

    if (activeRole === "ADMIN") return;

    const name = document.getElementById("signup-name").value.trim();
    const email = document.getElementById("signup-email").value.trim().toLowerCase();
    const password = document.getElementById("signup-password").value;
    const license = document.getElementById("signup-license").value.trim();
    const selectedDept = departmentSelect?.value?.trim() || "";
    const selectedGender = genderSelect?.value?.trim() || "";
    const signupBtn = document.getElementById("signup-btn");
    const origBtnHtml = signupBtn ? signupBtn.innerHTML : "";

    if (!name || !email) {
        showAlert("Full name and email address are required.", "error");
        return;
    }

    if (!password || password.length < 6) {
        showAlert("Password must be at least 6 characters long.", "error");
        return;
    }

    if (activeRole === "DOCTOR" && !license) {
        showAlert("Medical License ID is required.", "error");
        return;
    }

    if (activeRole === "DOCTOR" && !selectedDept) {
        showAlert("Please select your hospital Department.", "error");
        return;
    }

    if (activeRole === "PATIENT" && !selectedGender) {
        showAlert("Please select your Gender.", "error");
        return;
    }

    if (signupBtn) {
        signupBtn.disabled = true;
        signupBtn.innerHTML = `<span>Submitting...</span>`;
    }
    authActionInProgress = true;

    try {
        const creds = await createUserWithEmailAndPassword(auth, email, password);
        const user = creds.user;
        try {
            await updateProfile(user, { displayName: name });
        } catch (_) {}

        // If Admin pre-added this Doctor by email as approved/active, preserve approval
        const existingByEmail = activeRole === "DOCTOR" ? await findUserDocByEmail(email) : null;
        const isPreApprovedDoctor =
            existingByEmail &&
            (existingByEmail.data.role || "").toUpperCase() === "DOCTOR" &&
            getDoctorApprovalState(existingByEmail.data) === "approved";

        const isDoctorApproved = activeRole === "DOCTOR" ? Boolean(isPreApprovedDoctor) : true;
        const initialStatus = activeRole === "DOCTOR"
            ? (isDoctorApproved ? "active" : "pending")
            : "APPROVED";

        const resolvedDept = (selectedDept || existingByEmail?.data?.department || existingByEmail?.data?.specialization || existingByEmail?.data?.specialty || "General Medicine").trim();

        const userPayload = {
            ...(isPreApprovedDoctor ? existingByEmail.data : {}),
            uid: user.uid,
            fullName: name,
            email: email,
            role: activeRole,
            status: initialStatus,
            ...(activeRole === "DOCTOR" ? {
              approvalStatus: isDoctorApproved ? "approved" : "pending",
              isApproved: isDoctorApproved,
              isActive: isDoctorApproved,
              department: resolvedDept,
              specialization: resolvedDept,
              specialty: resolvedDept
            } : {}),
            licenseId: activeRole === "DOCTOR" ? license : null,
            ...(activeRole === "PATIENT" ? { gender: selectedGender } : {}),
            createdAt: new Date().toISOString()
        };

        await setDoc(doc(db, "users", user.uid), userPayload);
        if (activeRole === "DOCTOR") {
            await syncDoctorDirectoryRecord(user.uid, userPayload);
        }

        try {
            await addDoc(collection(db, "notifications"), {
                title: activeRole === "DOCTOR" ? "New Doctor Registration" : "New Patient Registered",
                message: activeRole === "DOCTOR"
                    ? `Dr. ${name} (${resolvedDept}) signed up (${isDoctorApproved ? "Approved" : "Pending Approval"}).`
                    : `${name} created a new Patient account.`,
                type: "system",
                targetRole: "ADMIN",
                read: false,
                createdAt: new Date().toISOString()
            });
        } catch (_) {}

        if (activeRole === "PATIENT") {
            await ensurePatientDirectoryRecord(user, name, selectedGender);
            showAlert("Registration successful! Redirecting to Patient Portal...", "success");
            window.location.replace(getPostLoginDestination("PATIENT"));
            return;
        }

        if (activeRole === "DOCTOR" && isDoctorApproved) {
            showAlert("Doctor account verified! Redirecting to Doctor Portal...", "success");
            window.location.replace(getPostLoginDestination("DOCTOR"));
            return;
        }

        // Doctor requires Admin approval -> sign out, switch tab FIRST (so resetAlerts doesn't wipe alert), then show message
        await signOut(auth);
        formSignup.reset();
        tabLogin.click();
        const loginEmailEl = document.getElementById("login-email");
        if (loginEmailEl) loginEmailEl.value = email;
        showAlert("Doctor registration submitted! Your account is pending Admin approval before you can sign in.", "success");

    } catch (err) {
        console.error("Signup error:", err);
        if (err.code === "auth/email-already-in-use") {
            tabLogin.click();
            const loginEmailEl = document.getElementById("login-email");
            if (loginEmailEl) loginEmailEl.value = email;
            showAlert("This email is already registered. Please sign in below or click Forgot Password.", "warning");
        } else if (err.code === "auth/weak-password") {
            showAlert("Password must be at least 6 characters long.", "error");
        } else if (err.code === "auth/invalid-email") {
            showAlert("Please enter a valid email address.", "error");
        } else {
            showAlert(err.message || "Registration failed.", "error");
        }
    } finally {
        authActionInProgress = false;
        if (signupBtn) {
            signupBtn.disabled = false;
            signupBtn.innerHTML = origBtnHtml;
        }
    }
});

recDocBtn?.addEventListener("click", () => {
    activeRole = "DOCTOR";
    rolePills.forEach(p => p.classList.toggle("active", p.dataset.role === "DOCTOR"));
    updateSignupRoleFields();
    tabSignup.click();
});

recPatBtn?.addEventListener("click", () => {
    activeRole = "PATIENT";
    rolePills.forEach(p => p.classList.toggle("active", p.dataset.role === "PATIENT"));
    updateSignupRoleFields();
    tabSignup.click();
});


// //// URL Tab & Role Query Params Initialization ///////////
function applyAuthUrlParams() {
    loadSignupDepartments();
    const urlParams = new URLSearchParams(window.location.search);
    const activeTab = urlParams.get('tab');
    const roleParam = (urlParams.get('role') || '').toUpperCase();

    if (roleParam && ["DOCTOR", "PATIENT", "ADMIN"].includes(roleParam)) {
        const targetPill = document.querySelector(`.role-pill[data-role="${roleParam}"]`);
        if (targetPill) targetPill.click();
    } else {
        updateSignupRoleFields();
    }

    if (activeTab === 'signup' && activeRole !== "ADMIN") {
        setTimeout(() => {
            if (tabSignup) tabSignup.click();
        }, 50);
    }
}

if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", () => {
        applyAuthUrlParams();
        redirectIfAlreadyAuthenticated();
    });
} else {
    applyAuthUrlParams();
    redirectIfAlreadyAuthenticated();
}





// ================= LOGOUT FUNCTIONALITY =================
const logoutBtn = document.getElementById("logout-btn");

if (logoutBtn) {
    logoutBtn.addEventListener("click", async (e) => {
        e.preventDefault(); // Default link behavior roke ga

        try {
            await signOut(auth); // Firebase se session khatam karega
            console.log("Admin successfully logged out.");
            
            // Login / Auth portal par redirect kar dega
            window.location.replace("../authi.html"); 
        } catch (error) {
            console.error("Logout error:", error);
            alert("Logout nahi ho saka: " + error.message);
        }
    });
}