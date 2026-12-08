import { supabase } from "./supabase-client.js";

const reviewForm = document.querySelector("#reviewForm");
const reviewerName = document.querySelector("#reviewerName");
const reviewBody = document.querySelector("#reviewBody");
const rating = document.querySelector("#rating");
const reviewSubmit = document.querySelector("#reviewSubmit");
const reviewStatus = document.querySelector("#reviewStatus");
const reviewAuthHint = document.querySelector("#reviewAuthHint");
const reviewLoginLink = document.querySelector("#reviewLoginLink");
const reviewList = document.querySelector("#reviewList");
const reviewsLoadStatus = document.querySelector("#reviewsLoadStatus");
const reviewCount = document.querySelector("#reviewCount");

function setReviewStatus(message, isError = false) {
  reviewStatus.textContent = message;
  reviewStatus.classList.toggle("is-error", isError);
}

function renderReviews(reviews) {
  reviewList.replaceChildren();
  reviewCount.textContent = `${reviews.length} ${reviews.length === 1 ? "review" : "reviews"}`;
  if (reviews.length === 0) {
    reviewsLoadStatus.textContent = "No reviews yet. Sign in and be the first to share your experience.";
    reviewsLoadStatus.hidden = false;
    return;
  }

  reviewsLoadStatus.hidden = true;
  for (const review of reviews) {
    const article = document.createElement("article");
    article.className = "review-card";

    const top = document.createElement("div");
    top.className = "review-card-top";
    const author = document.createElement("h3");
    author.textContent = review.reviewer_name;
    const date = document.createElement("time");
    date.dateTime = review.created_at;
    date.textContent = new Date(review.created_at).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
    top.append(author, date);

    const stars = document.createElement("p");
    stars.className = "review-stars";
    stars.setAttribute("aria-label", `${review.rating} out of 5 stars`);
    stars.textContent = `${"★".repeat(review.rating)}${"☆".repeat(5 - review.rating)}`;
    const body = document.createElement("p");
    body.className = "review-card-body";
    body.textContent = review.body;
    article.append(top, stars, body);
    reviewList.append(article);
  }
}

async function loadReviews() {
  reviewsLoadStatus.hidden = false;
  reviewsLoadStatus.textContent = "Loading reviews…";
  const { data, error } = await supabase
    .from("reviews")
    .select("reviewer_name, rating, body, created_at")
    .order("created_at", { ascending: false });

  if (error) {
    reviewCount.textContent = "";
    reviewsLoadStatus.textContent = "Reviews could not be loaded. Verify the Supabase project URL/key, reviews migration, and public read policy.";
    reviewsLoadStatus.classList.add("is-error");
    return;
  }
  renderReviews(data);
}

function updateReviewAccess(session) {
  const signedIn = Boolean(session);
  reviewForm.hidden = !signedIn;
  reviewLoginLink.hidden = signedIn;
  reviewAuthHint.textContent = signedIn
    ? "Your review will be published under your account name."
    : "Reviews can be read by everyone. Sign in to share your own.";
  if (session && !reviewerName.value) {
    reviewerName.value = session.user.user_metadata?.full_name || "";
  }
}

reviewForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  reviewSubmit.disabled = true;
  setReviewStatus("");

  try {
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!user) {
      updateReviewAccess(null);
      setReviewStatus("Your session expired. Sign in again to publish a review.", true);
      return;
    }

    const { error } = await supabase.from("reviews").insert({
      user_id: user.id,
      reviewer_name: reviewerName.value.trim(),
      rating: Number(rating.value),
      body: reviewBody.value.trim(),
    });
    if (error) throw error;
    reviewBody.value = "";
    setReviewStatus("Thanks! Your review has been published.");
    await loadReviews();
  } catch (error) {
    setReviewStatus(error.message || "Could not publish the review. Please try again.", true);
  } finally {
    reviewSubmit.disabled = false;
  }
});

await loadReviews();
const { data: { session }, error } = await supabase.auth.getSession();
if (error) setReviewStatus(error.message, true);
updateReviewAccess(session);
supabase.auth.onAuthStateChange((_event, nextSession) => updateReviewAccess(nextSession));
