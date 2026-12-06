# Help Desk demo: second review (2026-12-06)

This review was done separately from the Codex build runs. It covered edge cases, UX and security, and was checked against real local runs on Windows DESKTOP-1C0UTPK.

## Verified
- RLS is real and enforced in the database. The REST smoke (`scripts/help-desk-privacy-smoke.mjs`) signs in as each user with the anon key and the user's JWT:
  - Andrew (HR + Finance) sees 1001, 1002, 1003, 1004, 1008, 1010, 1011 and 1012.
  - Theo (IT) sees 1003, 1005, 1006, 1007 and 1009.
  - Theo gets zero HR messages, suggestions and corrections, and the HR message RPC refuses him.
- Ticket 1003 is split into department parts with their own subject, conversation and suggestion. IT never receives the HR part. Its subject differs by part ("Benefits enrollment" for HR, "Laptop access" for IT).
- The account switch is a real server-side sign-out and sign-in, so RLS applies to the new session.
  - The password comes from server env (`HELP_DESK_DEMO_PASSWORD`, else the test-password default) and never reaches the client.
  - The switch works only for the two allowlisted demo emails, only with `HELP_DESK_DEMO_SWITCH=1`, only when NODE_ENV and VERCEL_ENV are not production, and only against a local Supabase URL.
- Learning loop: the suggestion and the sent reply are stored atomically in one RPC. A correction row is written only when the text differs (whitespace-insensitive). The next similar ticket's suggestion is built on the server from the newest matching correction, so it is in the first HTML response, with attribution. With the fake or no provider, the result is deterministic.
- Ticket fields (status, priority, assignee, type) save, show "Saved", and persist after a reload. Assignees are limited to members of the part's department.
- The composer and Ticket panel clear the Milo launcher and its hint at 900, 1440 and 390 px. This is asserted with bounding boxes in e2e.
- Changes to shared Hub files are small and additive: sidebar entry gated by `helpdesk.beta`, a local-only demo login form on `/login`, a CSS clearance rule scoped to `[data-help-desk-ticket]`, `hasChatProvider()` in `lib/ai/provider.ts`, and a 3-line seed hook.

## Known limits (acceptable for the demo; fix before any real rollout)
- Local only. The switch refuses non-local Supabase, so a staging demo would need a deliberate change.
- The "original suggestion" text for a correction is posted from the client form. A tampered client could store a misleading correction within its own department. Fix: send the suggestion id only.
- A direct REST update by an agent can set `assignee_id` to any user. The server action checks membership, but the column grant does not.
- There is no lead "share with department" workflow. The shared ticket (1003) is seeded.
- The time-allowing extras are not built: first-reply timer pause on Hold, after-hours auto-reply, auto-close, global vs department admins, and Get help with wiki suggestions.
- After sending on #1001, #1001's own suggestion card also shows the learned wording and attribution. This is harmless, but present #1002 as the "learned" moment.
- With a real model configured, the async refresh path has not been exercised. The demo uses the fake provider by design.
- The Home page shows a hydration warning in dev (Radix id in HowWeWorkDialog). This is pre-existing Hub code and not Help Desk.
- On Windows: 4 unrelated Vitest tests fail (locale, `/var/task` path, timeout). 3 DB tests fail only because the local container name was changed. All Help Desk tests pass.
