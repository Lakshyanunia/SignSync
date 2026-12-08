import { supabase } from "./supabase-client.js";

const form = document.querySelector("#authForm");
const nameField = document.querySelector("#nameField");
const nameInput = document.querySelector("#name");
const emailInput = document.querySelector("#email");
const passwordInput = document.querySelector("#password");
const submitButton = document.querySelector("#authSubmit");
const modeToggle = document.querySelector("#modeToggle");
const resetPasswordButton = document.querySelector("#resetPassword");
const status = document.querySelector("#authStatus");
const signedInState = document.querySelector("#signedInState");
const signedInEmail = document.querySelector("#signedInEmail");
const signOutButton = document.querySelector("#signOutButton");

let isSignUp = false;

function showStatus(message, isError = false) {
  status.textContent = message;
  status.classList.toggle("is-error", isError);
}

function setMode(signUp) {
  isSignUp = signUp;
  nameField.hidden = !signUp;
  nameInput.required = signUp;
  passwordInput.autocomplete = signUp ? "new-password" : "current-password";
  submitButton.textContent = signUp ? "Create account" : "Sign in";
  modeToggle.textContent = signUp ? "Already have an account? Sign in" : "Create an account";
  resetPasswordButton.hidden = signUp;
  document.querySelector("#authTitle").textContent = signUp ? "Create account" : "Sign in";
  showStatus("");
}

function updateSession(session) {
  const isSignedIn = Boolean(session);
  form.hidden = isSignedIn;
  document.querySelector(".auth-options").hidden = isSignedIn;
  document.querySelector(".auth-footnote").hidden = isSignedIn;
  signedInState.hidden = !isSignedIn;
  if (session) signedInEmail.textContent = session.user.email || "your account";
}

modeToggle.addEventListener("click", () => setMode(!isSignUp));

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  submitButton.disabled = true;
  showStatus("");

  try {
    if (isSignUp) {
      const { data, error } = await supabase.auth.signUp({
        email: emailInput.value.trim(),
        password: passwordInput.value,
        options: {
          data: { full_name: nameInput.value.trim() },
          emailRedirectTo: `${window.location.origin}/login.html`,
        },
      });
      if (error) throw error;
      if (data.session) {
        window.location.assign("index.html");
        return;
      }
      setMode(false);
      showStatus("Account created. Check your email to confirm your address, then sign in.");
    } else {
      const { error } = await supabase.auth.signInWithPassword({
        email: emailInput.value.trim(),
        password: passwordInput.value,
      });
      if (error) throw error;
      window.location.assign("index.html");
    }
  } catch (error) {
    showStatus(error.message || "Authentication failed. Please try again.", true);
  } finally {
    submitButton.disabled = false;
  }
});

resetPasswordButton.addEventListener("click", async () => {
  const email = emailInput.value.trim();
  if (!email) {
    showStatus("Enter your email address first so we can send a reset link.", true);
    emailInput.focus();
    return;
  }

  resetPasswordButton.disabled = true;
  showStatus("");
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/login.html`,
    });
    if (error) throw error;
    showStatus("If an account exists for that email, a password reset link is on its way.");
  } catch (error) {
    showStatus(error.message || "Could not send the reset email. Please try again.", true);
  } finally {
    resetPasswordButton.disabled = false;
  }
});

signOutButton.addEventListener("click", async () => {
  signOutButton.disabled = true;
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    updateSession(null);
    showStatus("You have signed out.");
  } catch (error) {
    showStatus(error.message || "Could not sign out. Please try again.", true);
  } finally {
    signOutButton.disabled = false;
  }
});

const { data: { session }, error } = await supabase.auth.getSession();
if (error) showStatus(error.message, true);
updateSession(session);
supabase.auth.onAuthStateChange((_event, nextSession) => updateSession(nextSession));
