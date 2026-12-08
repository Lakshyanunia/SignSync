# SignSync

SignSync is a browser-based communication pilot with a Gemini-assisted sign reader (words, numbers, and fingerspelled letters), a sign manual, browser speech features, Supabase authentication, reviews, and a support contact form.

## Deploy on Vercel

Camera and microphone access require HTTPS. Deploy this project to Vercel and use the generated `https://<project>.vercel.app` address; opening the HTML file directly will not provide camera access.

1. Push this project to a GitHub repository and import that repository in the Vercel dashboard (or deploy directly with Vercel CLI). Set the project root to the folder containing `index.html` and `vercel.json`.
2. In Vercel Project Settings → Environment Variables, add `GEMINI_API_KEY` using a key from Google AI Studio. Keep the key only in Vercel's server-side environment.
3. Deploy or redeploy the project, then open its HTTPS URL, agree to the image-sharing consent, and start the camera.

Vercel serves the static pages and the Python functions in `api/`, which expose `/api/health` and `/api/recognize`. The browser never receives the Gemini key; the function sends each cropped hand JPEG to Google's Gemini `generateContent` API. Images are not saved by this app, but they leave the device and are subject to Google's API data terms, limits, and possible charges.

Gemini Vision is a general multimodal model, not an ISL-trained interpreter. The prompt asks it to classify one static fingerspelled A-Z handshape and reject unclear input, but predictions can still be wrong. It cannot translate moving signs, words, facial grammar, or continuous ISL conversations. Check results with the Sign Manual and fluent Deaf ISL signers.

## Configure Supabase

1. Replace the project URL and publishable (or anon) key in `supabase-client.js` with values from your Supabase project's API settings. Never put a `service_role` key in browser code.
2. Apply the SQL files in `supabase/migrations/` to the project in filename order (`reviews` and `contact_messages` tables and RLS policies).
3. Enable email/password authentication in Supabase Auth and add the deployed Vercel URL to the allowed redirect URLs.

## Sign Manual

The Sign Manual keeps the official ISL alphabet and number charts, common everyday sign references, and usage notes. Use it as a learning reference; the camera reader recognizes still alphabet handshapes only.

Browser speech recognition may use the browser vendor's services.
