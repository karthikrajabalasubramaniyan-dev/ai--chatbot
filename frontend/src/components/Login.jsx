import React, { useState } from "react";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
} from "firebase/auth";
import { auth } from "../firebase";

function Login() {
  const [isSignup, setIsSignup] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setMessage("");
    setLoading(true);

    try {
      if (isSignup) {
        await createUserWithEmailAndPassword(auth, email, password);
        setMessage("Account created successfully!");
      } else {
        await signInWithEmailAndPassword(auth, email, password);
        setMessage("Login successful!");
      }
    } catch (error) {
      if (error.code === "auth/email-already-in-use") {
        setMessage("Email already registered.");
      } else if (error.code === "auth/invalid-email") {
        setMessage("Please enter a valid email.");
      } else if (error.code === "auth/weak-password") {
        setMessage("Password should be at least 6 characters.");
      } else if (
        error.code === "auth/invalid-credential" ||
        error.code === "auth/wrong-password"
      ) {
        setMessage("Invalid email or password.");
      } else {
        setMessage(error.message);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="vexa-auth-container">
      <div className="vexa-auth-card">
        {/* Custom Geometric VEXA Emblem SVG */}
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

        <h1 className="vexa-auth-title">VEXA</h1>

        <p className="vexa-auth-subtitle">
          Multi-Model Intelligence • 2001–2026 Grounding
        </p>

        <form className="vexa-auth-form" onSubmit={handleSubmit}>
          <div className="vexa-input-group">
            <label htmlFor="vexa-email">Email Address</label>
            <input
              id="vexa-email"
              type="email"
              placeholder="Enter your email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
            />
          </div>

          <div className="vexa-input-group">
            <label htmlFor="vexa-password">Password</label>
            <input
              id="vexa-password"
              type="password"
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={isSignup ? "new-password" : "current-password"}
              required
            />
          </div>

          <button
            type="submit"
            className="vexa-auth-btn"
            disabled={loading}
          >
            {loading
              ? "Please wait..."
              : isSignup
                ? "Create Account"
                : "Sign In to VEXA"}
          </button>
        </form>

        {message && (
          <p className="vexa-login-message">
            {message}
          </p>
        )}

        <div className="vexa-toggle-auth">
          {isSignup
            ? "Already have an account?"
            : "Don't have an account?"}
          <button
            type="button"
            className="vexa-switch-button"
            onClick={() => {
              setIsSignup(!isSignup);
              setMessage("");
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
