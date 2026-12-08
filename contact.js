import { supabase } from "./supabase-client.js";

const contactForm = document.querySelector("#contactForm");
const contactName = document.querySelector("#contactName");
const contactEmail = document.querySelector("#contactEmail");
const contactSubmit = document.querySelector("#contactSubmit");
const contactStatus = document.querySelector("#contactStatus");

function showStatus(message, isError = false) {
  contactStatus.textContent = message;
  contactStatus.classList.toggle("is-error", isError);
}

contactForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  contactSubmit.disabled = true;
  showStatus("");

  try {
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;

    const { error } = await supabase.from("contact_messages").insert({
      user_id: session?.user.id || null,
      name: contactName.value.trim(),
      email: contactEmail.value.trim(),
      subject: document.querySelector("#contactSubject").value.trim(),
      message: document.querySelector("#contactMessage").value.trim(),
    });
    if (error) throw error;

    contactForm.reset();
    showStatus("Thanks for reaching out. Your message has been sent.");
  } catch (error) {
    showStatus(error.message || "Your message could not be sent. Please try again.", true);
  } finally {
    contactSubmit.disabled = false;
  }
});

const { data: { session }, error } = await supabase.auth.getSession();
if (error) {
  showStatus("Your sign-in status could not be checked. You can still send a message.", true);
} else if (session) {
  contactName.value = session.user.user_metadata?.full_name || "";
  contactEmail.value = session.user.email || "";
}
