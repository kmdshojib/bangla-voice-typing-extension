# Bangla Voice Typing v1.6.0

A Chrome/Edge Manifest V3 extension for Bangla (`bn-BD`) voice typing into the last selected input, textarea, or contenteditable editor.

## Important first-time setup

1. Remove any older version from `chrome://extensions`.
2. Extract the ZIP and choose **Load unpacked**.
3. Reload the website where you want to type.
4. Select the input field and click the extension icon.
5. Click **মাইক্রোফোন সেটআপ করুন**.
6. On the full setup page, click **মাইক্রোফোন permission দিন** and choose **Allow**.
7. Return to the website, select the field again, and click the extension icon.
8. Keep the popup open while speaking.

## v1.6.0 fixes

- Permission is requested from a full extension page instead of a small popup.
- Uses the authorized microphone `MediaStreamTrack` directly with `SpeechRecognition.start(track)` on Chrome 135+.
- Adds startup timeouts so the UI cannot remain stuck on “preparing”.
- Keeps the microphone track alive for the full recognition session.
- Continues to support normal form fields, React/Next.js inputs, and contenteditable editors such as Gemini.

## Spoken punctuation

- `কমা` → `,`
- `দাঁড়ি` → `।`
- `প্রশ্নবোধক` → `?`
- `বিস্ময়বোধক` → `!`
- `নতুন লাইন` → line break
- `নতুন প্যারাগ্রাফ` → paragraph break
