import React, { useState, useRef } from "react";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut
} from "firebase/auth";
import {
  auth,
  authPersistenceReady,
  isAuthPersistenceReady,
  googleProvider,
  microsoftProvider,
  githubProvider,
  signInWithPopup,
  signInWithRedirect,
  sendEmailVerification,
  reload
} from "../firebase";
import { fetchApi } from "../utils/apiConfig";

const TRUSTED_OAUTH_PROVIDERS = ["google.com", "microsoft.com", "github.com"];

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "tempmail.com",
  "10minutemail.com",
  "10minutemail.net",
  "guerrillamail.com",
  "guerrillamail.info",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamail.biz",
  "guerrillamail.de",
  "grr.la",
  "sharklasers.com",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "mailinator.com",
  "throwawaymail.com",
  "trashmail.com",
  "trashmail.net",
  "fakeinbox.com",
  "getnada.com",
  "dispostable.com",
  "temp-mail.org",
  "temp-mail.io",
  "tempmailo.com",
  "tempail.com",
  "maildrop.cc",
  "mintemail.com",
  "mytemp.email",
  "mohmal.com",
  "burnermail.io",
  "emailondeck.com",
  "harakirimail.com",
  "spamgourmet.com",
  "discard.email",
  "mailnesia.com",
  "anonbox.net",
  "mailcatch.com",
  "mailexpire.com",
  "spam4.me",
  "wegwerfmail.de",
  "test.com",
  "example.com",
  "fake.com"
]);

const STRICT_EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

function isStrictValidEmail(normalizedEmail) {
  if (!normalizedEmail || !STRICT_EMAIL_REGEX.test(normalizedEmail)) return false;
  const [localPart = "", domain = ""] = normalizedEmail.split("@");
  if (!localPart || !domain) return false;
  if (localPart.startsWith(".") || localPart.endsWith(".") || localPart.includes("..")) {
    return false;
  }
  return /\.[a-zA-Z]{2,}$/.test(domain);
}

function isDisposableEmailDomain(domain) {
  if (!domain) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  for (const blocked of DISPOSABLE_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

function isRestrictedInAppBrowser() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /FBAN|FBAV|Instagram|WhatsApp|Line|wv/i.test(ua);
}

function isDesktopBrowser() {
  if (typeof navigator === "undefined") return false;
  if (isRestrictedInAppBrowser()) return false;
  const ua = navigator.userAgent || "";
  return !/Android|iPhone|iPad|iPod|Mobile|Tablet|IEMobile|Opera Mini/i.test(ua);
}

function isUserVerified(currentUser) {
  if (!currentUser) return false;
  if (currentUser.emailVerified === true) return true;
  return Boolean(
    currentUser.providerData?.some((provider) =>
      TRUSTED_OAUTH_PROVIDERS.includes(provider.providerId)
    )
  );
}

function VexaLogoBadge() {
  return (
    <div className="vexa-logo-badge" aria-hidden="true">
      <svg
        width="36"
        height="36"
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <linearGradient
            id="vexa-v-grad"
            x1="6"
            y1="7"
            x2="30"
            y2="29"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#10b981" />
            <stop offset="100%" stopColor="#06b6d4" />
          </linearGradient>
        </defs>
        <path
          d="M7.5 8.5L18 28.5L28.5 8.5"
          stroke="url(#vexa-v-grad)"
          strokeWidth="3.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M13 8.5L18 18.2L23 8.5"
          stroke="#fafafa"
          strokeOpacity="0.9"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function Login({ unverifiedUser = null, onVerificationUpdated }) {
  const [isSignup, setIsSignup] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [socialLoading, setSocialLoading] = useState("");
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [showResendLink, setShowResendLink] = useState(false);
  const [inAppBrowserNotice, setInAppBrowserNotice] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const unverifiedCredsRef = useRef(null);

  // Only show secondary pending-verification gate when Firebase still holds an active unverified session (e.g. reload)
  const pendingUser =
    !loading && auth.currentUser && !isUserVerified(auth.currentUser)
      ? auth.currentUser
      : !loading && unverifiedUser && auth.currentUser
        ? unverifiedUser
        : null;

  const setStatusMessage = (text, error = false) => {
    setMessage(text);
    setIsError(error);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setMessage("");
    setIsError(false);
    setShowResendLink(false);
    setShowPassword(false);

    const normalizedEmail = email.trim().toLowerCase();

    if (!isStrictValidEmail(normalizedEmail)) {
      setStatusMessage("Please enter a valid email address.", true);
      return;
    }

    const domain = normalizedEmail.split("@")[1];
    if (isDisposableEmailDomain(domain)) {
      setStatusMessage(
        "Disposable or fake email domains are not allowed. Please use your real email address.",
        true
      );
      return;
    }

    setLoading(true);

    try {
      if (!isAuthPersistenceReady()) {
        await authPersistenceReady;
      }
      if (isSignup) {
        // Verify original email domain & active DNS MX records on backend before creating account
        let domainCheckRes;
        try {
          domainCheckRes = await fetchApi("/api/validate-email", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: normalizedEmail })
          });
        } catch {
          setStatusMessage(
            "Unable to verify your email domain with the server. Please make sure the backend is running.",
            true
          );
          return;
        }

        const domainData = await domainCheckRes.json().catch(() => ({}));
        if (!domainCheckRes.ok || !domainData.valid) {
          setStatusMessage(
            domainData.reason ||
              domainData.error ||
              "Please enter a real email address with a valid domain.",
            true
          );
          return;
        }

        const credential = await createUserWithEmailAndPassword(
          auth,
          normalizedEmail,
          password
        );

        await sendEmailVerification(credential.user);
        await signOut(auth);

        setIsSignup(false);
        setPassword("");
        setShowResendLink(false);
        unverifiedCredsRef.current = null;
        setStatusMessage(
          "Verification link sent to your email! Please verify your inbox and then Sign In.",
          false
        );
      } else {
        const credential = await signInWithEmailAndPassword(
          auth,
          normalizedEmail,
          password
        );

        if (!isUserVerified(credential.user)) {
          unverifiedCredsRef.current = {
            email: normalizedEmail,
            password
          };
          await signOut(auth);
          setShowResendLink(true);
          setStatusMessage(
            "Email not verified yet. Please check your inbox (and spam folder) to verify your email.",
            true
          );
        } else {
          unverifiedCredsRef.current = null;
          setShowResendLink(false);
          setStatusMessage("Login successful!", false);
        }
      }
    } catch (error) {
      if (error.code === "auth/email-already-in-use") {
        setStatusMessage("Email already registered. Please sign in instead.", true);
      } else if (error.code === "auth/invalid-email") {
        setStatusMessage("Please enter a valid email.", true);
      } else if (error.code === "auth/weak-password") {
        setStatusMessage("Password should be at least 6 characters.", true);
      } else if (
        error.code === "auth/invalid-credential" ||
        error.code === "auth/wrong-password" ||
        error.code === "auth/user-not-found"
      ) {
        setStatusMessage("Invalid email or password.", true);
      } else if (error.code === "auth/too-many-requests") {
        setStatusMessage("Too many attempts. Please try again in a few minutes.", true);
      } else {
        setStatusMessage(error.message || "Authentication failed.", true);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCopyCurrentLink = async () => {
    const targetUrl = window.location.href;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(targetUrl);
      } else {
        throw new Error("Clipboard API unavailable");
      }
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = targetUrl;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand("copy");
      } finally {
        document.body.removeChild(textarea);
      }
    }
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2400);
  };

  const handleSocialLogin = async (provider, providerName) => {
    setMessage("");
    setIsError(false);
    setInAppBrowserNotice(false);

    if (isRestrictedInAppBrowser()) {
      setInAppBrowserNotice(true);
      return;
    }

    setSocialLoading(providerName);

    try {
      if (!isAuthPersistenceReady()) {
        await authPersistenceReady;
      }
      await signInWithPopup(auth, provider);
    } catch (error) {
      const msgText = String(error?.message || "");
      const isStorageStateError =
        error?.code === "auth/web-storage-unsupported" ||
        /initial state|sessionStorage/i.test(msgText);

      if (error.code === "auth/popup-blocked") {
        if (isDesktopBrowser()) {
          try {
            await signInWithRedirect(auth, provider);
            return;
          } catch (redirectError) {
            const rMsg = String(redirectError?.message || "");
            if (/initial state|sessionStorage/i.test(rMsg)) {
              setStatusMessage(
                "Pop-up was blocked and browser storage is restricted. Please allow pop-ups or sign in with Email above.",
                true
              );
            } else {
              setStatusMessage(
                redirectError.message || `${providerName} sign-in failed.`,
                true
              );
            }
          }
        } else {
          setStatusMessage(
            "Pop-up was blocked by your browser. Please allow pop-ups for VEXA and try again, or sign in with Email above.",
            true
          );
        }
      } else if (isStorageStateError) {
        setInAppBrowserNotice(true);
      } else if (error.code === "auth/popup-closed-by-user") {
        setStatusMessage(`${providerName} sign-in popup was closed.`, true);
      } else if (error.code === "auth/cancelled-popup-request") {
        // Ignore duplicate popup trigger
      } else if (error.code === "auth/account-exists-with-different-credential") {
        setStatusMessage(
          "An account already exists with this email under another sign-in provider.",
          true
        );
      } else if (error.code === "auth/operation-not-allowed") {
        setStatusMessage(
          `${providerName} sign-in is not enabled in Firebase Authentication yet.`,
          true
        );
      } else {
        setStatusMessage(error.message || `${providerName} sign-in failed.`, true);
      }
    } finally {
      setSocialLoading("");
    }
  };

  const handleResendVerification = async () => {
    if (verifyBusy) return;
    const savedCreds = unverifiedCredsRef.current;
    if (!pendingUser && !savedCreds) return;

    setVerifyBusy(true);
    setMessage("");
    setIsError(false);

    try {
      if (pendingUser) {
        await sendEmailVerification(pendingUser);
        setStatusMessage(
          `Verification email resent to ${pendingUser.email}. Check your Inbox and Spam folder.`,
          false
        );
      } else if (savedCreds) {
        const cred = await signInWithEmailAndPassword(
          auth,
          savedCreds.email,
          savedCreds.password
        );
        await sendEmailVerification(cred.user);
        await signOut(auth);
        setShowResendLink(false);
        setStatusMessage(
          `Verification link resent to ${savedCreds.email}! Please verify your inbox and then Sign In.`,
          false
        );
      }
    } catch (error) {
      if (error.code === "auth/too-many-requests") {
        setStatusMessage(
          "Verification email was recently sent. Please wait a minute before requesting another.",
          true
        );
      } else {
        setStatusMessage(error.message || "Failed to resend verification email.", true);
      }
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleCheckVerification = async () => {
    if (!pendingUser || verifyBusy) return;
    setVerifyBusy(true);
    setMessage("");
    setIsError(false);

    try {
      await reload(pendingUser);
      const refreshed = auth.currentUser || pendingUser;
      if (refreshed.emailVerified) {
        setStatusMessage("Email verified! Opening VEXA...", false);
        onVerificationUpdated?.();
      } else {
        setStatusMessage(
          "Not verified yet. Please click the verification link in your email inbox first.",
          true
        );
      }
    } catch (error) {
      setStatusMessage(error.message || "Could not refresh verification status.", true);
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleSignOutPending = async () => {
    setVerifyBusy(true);
    try {
      await signOut(auth);
      setMessage("");
      setIsError(false);
      setPassword("");
    } catch (error) {
      setStatusMessage(error.message || "Sign out failed.", true);
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleForgotPassword = async () => {
    if (resetBusy || loading || Boolean(socialLoading)) return;
    setShowResendLink(false);

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      setStatusMessage(
        "Please enter your email address first to reset your password.",
        true
      );
      return;
    }

    if (!isStrictValidEmail(normalizedEmail)) {
      setStatusMessage("Please enter a valid email address.", true);
      return;
    }

    const domain = normalizedEmail.split("@")[1];
    if (isDisposableEmailDomain(domain)) {
      setStatusMessage(
        "Disposable or fake email domains are not allowed. Please use your real email address.",
        true
      );
      return;
    }

    setResetBusy(true);
    setMessage("");
    setIsError(false);

    try {
      await sendPasswordResetEmail(auth, normalizedEmail);
      setStatusMessage(
        "If an account exists for this email, a password reset link has been sent. Please check your inbox and spam folder.",
        false
      );
    } catch (error) {
      if (error.code === "auth/user-not-found") {
        setStatusMessage(
          "If an account exists for this email, a password reset link has been sent. Please check your inbox and spam folder.",
          false
        );
      } else if (error.code === "auth/too-many-requests") {
        setStatusMessage(
          "Too many password reset requests. Please wait a few minutes before trying again.",
          true
        );
      } else if (error.code === "auth/invalid-email") {
        setStatusMessage("Please enter a valid email address.", true);
      } else {
        setStatusMessage(
          error.message || "Failed to send password reset email.",
          true
        );
      }
    } finally {
      setResetBusy(false);
    }
  };

  // Verified Email Gate Screen
  if (pendingUser) {
    return (
      <div className="vexa-auth-container">
        <div className="vexa-auth-card vexa-verify-card">
          <VexaLogoBadge />

          <h1 className="vexa-auth-title">Verify Your Original Email</h1>
          <p className="vexa-auth-subtitle">
            Only verified original email accounts can access VEXA.
          </p>

          <div className="vexa-verify-email-box">
            <span className="vexa-verify-label">Verification link sent to</span>
            <span className="vexa-verify-address">{pendingUser.email}</span>
          </div>

          <p className="vexa-verify-hint">
            Open your inbox (or spam folder), click the confirmation link, and then tap{" "}
            <strong>I&apos;ve Verified — Check Again</strong> below.
          </p>

          <div className="vexa-verify-actions">
            <button
              type="button"
              className="vexa-auth-btn"
              onClick={handleCheckVerification}
              disabled={verifyBusy}
            >
              {verifyBusy ? "Checking..." : "I've Verified — Check Again"}
            </button>

            <button
              type="button"
              className="vexa-secondary-btn"
              onClick={handleResendVerification}
              disabled={verifyBusy}
            >
              Resend Verification Email
            </button>

            <button
              type="button"
              className="vexa-ghost-btn"
              onClick={handleSignOutPending}
              disabled={verifyBusy}
            >
              Sign Out
            </button>
          </div>

          {message && (
            <p className={`vexa-login-message ${isError ? "error" : ""}`}>
              {message}
            </p>
          )}
        </div>
      </div>
    );
  }

  const isBusy = loading || Boolean(socialLoading) || resetBusy;

  return (
    <div className="vexa-auth-container">
      <div className="vexa-auth-card">
        <VexaLogoBadge />

        <h1 className="vexa-auth-title">VEXA</h1>

        <p className="vexa-auth-subtitle">
          Multi-Model Intelligence • 2001–2026 Grounding
        </p>

        {inAppBrowserNotice && (
          <div className="vexa-inapp-notice" role="alert">
            <p className="vexa-inapp-notice-text">
              For Google Sign-In, tap the menu (•••) and choose &apos;Open in Browser&apos; (Chrome / Safari), or sign in with Email below.
            </p>
            <button
              type="button"
              className="vexa-inapp-copy-btn"
              onClick={handleCopyCurrentLink}
            >
              {linkCopied ? "Link Copied!" : "Copy Link"}
            </button>
          </div>
        )}

        <form className="vexa-auth-form" onSubmit={handleSubmit}>
          <div className="vexa-input-group">
            <label htmlFor="vexa-email">Email Address</label>
            <input
              id="vexa-email"
              type="email"
              placeholder="you@domain.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
              disabled={isBusy}
            />
          </div>

          <div className="vexa-input-group">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                width: "100%"
              }}
            >
              <label htmlFor="vexa-password">Password</label>
              {!isSignup && (
                <button
                  type="button"
                  className="vexa-switch-button"
                  style={{ fontSize: "0.82rem", marginLeft: 0 }}
                  onClick={handleForgotPassword}
                  disabled={isBusy}
                >
                  {resetBusy ? "Sending reset link..." : "Forgot password?"}
                </button>
              )}
            </div>
            <div className="vexa-password-wrap">
              <input
                id="vexa-password"
                type={showPassword ? "text" : "password"}
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={isSignup ? "new-password" : "current-password"}
                required
                disabled={isBusy}
              />
              <button
                type="button"
                className="vexa-password-toggle"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                title={showPassword ? "Hide password" : "Show password"}
                disabled={isBusy}
              >
                {showPassword ? (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                ) : (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            className="vexa-auth-btn"
            disabled={isBusy}
          >
            {loading
              ? isSignup
                ? "Verifying email..."
                : "Signing in..."
              : isSignup
                ? "Create Verified Account"
                : "Sign In to VEXA"}
          </button>
        </form>

        {message && (
          <p className={`vexa-login-message ${isError ? "error" : ""}`}>
            {message}
          </p>
        )}

        {showResendLink && (
          <div style={{ marginTop: "8px", textAlign: "center" }}>
            <button
              type="button"
              className="vexa-switch-button"
              onClick={handleResendVerification}
              disabled={verifyBusy || isBusy}
            >
              {verifyBusy ? "Resending verification..." : "Resend Verification Email"}
            </button>
          </div>
        )}

        <div className="vexa-auth-divider">
          <span>OR CONTINUE WITH</span>
        </div>

        <div className="vexa-social-stack">
          <button
            type="button"
            className="vexa-social-btn"
            onClick={() => handleSocialLogin(googleProvider, "Google")}
            disabled={isBusy}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#EA4335"
                d="M12 5.04c1.64 0 3.12.56 4.28 1.66l3.2-3.2C17.53 1.69 14.96.6 12 .6 7.42.6 3.47 3.23 1.54 7.07l3.73 2.9C6.15 7.12 8.83 5.04 12 5.04z"
              />
              <path
                fill="#4285F4"
                d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.51h6.45c-.28 1.49-1.12 2.75-2.39 3.6l3.71 2.88c2.17-2 3.72-4.94 3.72-8.72z"
              />
              <path
                fill="#FBBC05"
                d="M5.27 14.97A6.98 6.98 0 0 1 4.9 12c0-1.03.18-2.03.37-2.97L1.54 6.13A11.4 11.4 0 0 0 .6 12c0 1.84.44 3.58 1.21 5.13l3.46-2.16z"
              />
              <path
                fill="#34A853"
                d="M12 23.4c3.08 0 5.66-1.02 7.55-2.77l-3.71-2.88c-1.02.69-2.33 1.1-3.84 1.1-3.17 0-5.85-2.14-6.81-5.02l-3.73 2.9C3.47 20.77 7.42 23.4 12 23.4z"
              />
            </svg>
            <span>
              {socialLoading === "Google" ? "Connecting Google..." : "Continue with Google"}
            </span>
          </button>

          <button
            type="button"
            className="vexa-social-btn"
            onClick={() => handleSocialLogin(microsoftProvider, "Microsoft")}
            disabled={isBusy}
          >
            <svg width="18" height="18" viewBox="0 0 21 21" aria-hidden="true">
              <rect x="1" y="1" width="9" height="9" fill="#F25022" />
              <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
              <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
              <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
            </svg>
            <span>
              {socialLoading === "Microsoft"
                ? "Connecting Microsoft..."
                : "Continue with Microsoft"}
            </span>
          </button>

          <button
            type="button"
            className="vexa-social-btn"
            onClick={() => handleSocialLogin(githubProvider, "GitHub")}
            disabled={isBusy}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="#fafafa"
              aria-hidden="true"
            >
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M12 1.5C6.2 1.5 1.5 6.2 1.5 12c0 4.64 3.01 8.57 7.18 9.96.52.1.72-.22.72-.5v-1.76c-2.92.64-3.54-1.41-3.54-1.41-.48-1.22-1.17-1.54-1.17-1.54-.95-.65.07-.64.07-.64 1.05.08 1.61 1.08 1.61 1.08.94 1.61 2.46 1.14 3.06.87.09-.68.37-1.14.67-1.4-2.33-.26-4.78-1.17-4.78-5.19 0-1.15.41-2.09 1.08-2.82-.11-.27-.47-1.33.1-2.78 0 0 .88-.28 2.89 1.08a10.05 10.05 0 0 1 5.26 0c2.01-1.36 2.89-1.08 2.89-1.08.57 1.45.21 2.51.1 2.78.67.73 1.08 1.67 1.08 2.82 0 4.03-2.46 4.92-4.8 5.18.38.33.72.97.72 1.96v2.9c0 .28.19.61.73.5A10.5 10.5 0 0 0 22.5 12c0-5.8-4.7-10.5-10.5-10.5z"
              />
            </svg>
            <span>
              {socialLoading === "GitHub" ? "Connecting GitHub..." : "Continue with GitHub"}
            </span>
          </button>
        </div>

        <div className="vexa-toggle-auth">
          {isSignup
            ? "Already have an account?"
            : "Don't have an account?"}
          <button
            type="button"
            className="vexa-switch-button"
            disabled={isBusy}
            onClick={() => {
              setIsSignup(!isSignup);
              setMessage("");
              setIsError(false);
              setShowResendLink(false);
              setShowPassword(false);
              unverifiedCredsRef.current = null;
              setEmail("");
              setPassword("");
            }}
          >
            {isSignup ? "Login" : "Sign Up"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default Login;
