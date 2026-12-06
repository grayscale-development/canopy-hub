# Help Desk — Dec 4 demo spec

> Historical gated spec, copied from the reference. Zach's December 6 continuation supersedes its staging, branch, tool, and worktree instructions: this demo is local-only in `v2.3-help-desk`, with no deployment, PR, or version bump. See [ROLLBACK.md](ROLLBACK.md) for the authorized local rollback.

Short build spec for a ticketing module inside Canopy Hub. Follow Hub `AGENTS.md` and `AI.md` to the letter. Product name is **Help Desk** everywhere (never "Requests"). Looks and works like the Hub. Staging only.

Target: Friday 4 December 2026. Zach runs the demo alone in about 15 minutes on staging. Official Zendesk window around 8–9 December is buffer.

## What we are building

A new Help Desk area in the Hub sidebar, behind a beta permission, on a release branch, deployed to staging only.

Must be in the 4 December demo:

- Department inboxes/queues. HR and Finance are deep; other departments are lighter. Ticket fields, a conversation view, and AI on the ticket.
- Multi-source tickets (email, phone, API) shown in the UI only. They do not have to actually send or receive. Email intake is a **faked inbox** with seeded threads already in the queue. Do **not** add a "simulate email" button or any "simulated" labels.
- HR privacy, enforced in the database, not just hidden in the UI. If a ticket spans HR and IT, an IT user sees only the IT part. HR notes are never visible across departments. The live demo: switch to an IT login and the HR notes are gone. This must be real RLS / access control.
- AI suggested replies with a learning loop. This is the key 4 December moment. Script and rehearse the exact path: AI suggests a reply; the agent edits and sends; the next similar ticket suggests the edited wording. Seeded data is fine. Keep a fallback if the model is slow or down (show the stored suggestion / last correction).

Include if time allows, in this order:

1. First-reply timer that pauses on Hold
2. After-hours auto-reply copy (can be seeded; does not need a live mailer)
3. Auto-close after Solved
4. Global vs department admins
5. Get help, with wiki article suggestions as the user types

Cut first if time is short: reporting/overview, then the multi-department onboarding ticket. **Do not cut** the AI learning-loop moment or HR privacy.

## Constraints (hard)

- Staging only. Release branch off current `origin/main` (suggested name `v2.3-help-desk`). PRs target that release branch only.
- No merge to `main`. No production database, migrations, env, or deploy.
- Code only via Grok Build. Codex is blocked until 23 December.
- Repo is `~/git-other/grayscale/canopy-hub`. Never checkout, stash, or edit that working tree. No git worktrees inside the `canopy-hub` folder. Use a fresh worktree under `/tmp/wt-help-desk/`.
- Reuse Hub stack, tokens, sidebar, buttons, typography, and `components/ui`. No new design system.
- Never print secrets or staging login values in logs, PRs, screenshots, or chat.
- Fake people and tickets only. No real HR, loan, or vendor data.

## Data, permissions, and privacy

Permissions (beta, seed on staging only):

- `helpdesk.agent` — work tickets in your department(s)
- `helpdesk.lead` — see every ticket in your department(s)
- `helpdesk.admin` — hours, holidays, categories, rules, saved replies (global admin)
- A beta/nav permission so Help Desk appears in the sidebar only for demo users

Suggested tables (prefix `helpdesk_`, staging migrations only): tickets, messages (public replies, internal notes, phone-log and system events), AI suggestions, AI corrections (learning loop), business hours / holidays / SLA policies, and only if time allows: workflow tasks, rules, macros, CSAT.

RLS (must be real, tested with two logins):

- A user sees a ticket only if it belongs to a department they may work, or a part of a multi-department ticket that was shared with their department.
- HR messages/notes with visibility `hr` or department `HR` are invisible to everyone who is not in the HR group, including IT, even when IT can see their own part of the same ticket.
- Leads can transfer / share a ticket with another department; only then does that department see the shared part.
- Do not copy Zendesk's "user notes visible on the person record across departments."

AI loop:

- Store the suggestion and the sent reply. If they differ, write a correction row.
- The next similar ticket (same type / close subject) must build its suggestion from those corrections plus wiki text. No model fine-tune. If the API fails, fall back to the last stored suggestion or correction so the demo still runs.

Faked inbox:

- Seed HR and Finance threads that look like email, plus at least one phone and one API-sourced ticket (source badge only).
- Seed the learning-loop pair: ticket A (suggestion + edited send already in history, or ready to edit live) and ticket B (similar, waiting so the new suggestion shows the edited wording). Also seed an IT user who cannot see HR notes.
- No simulate-email control in the UI.

## Demo script (Zach, ~15 min, staging)

Signed in as an HR (and maybe IT) lead, matching the mockups' Andrew Bird unless staging users differ. Never document real passwords.

1. Open Help Desk. HR queue looks like the Hub, not a wide table.
2. Open a garnishment-style ticket. Show the suggested reply. Send it as written once if useful, then **edit and send** on the scripted ticket so the correction is stored.
3. Open the next similar ticket. Show that the suggested wording now follows the edit. If the model is down, use the fallback so this moment still happens.
4. Switch to the IT demo login. Confirm HR notes are absent and that IT sees only its part of a shared ticket.
5. If time allows: Hold pausing the first-reply timer, after-hours ack, Get help with wiki suggestions, admin hours.

Rehearse this path. Keep a backup recording of the AI moment.

## Build order

1. This spec (done before any code).
2. Release branch and worktree. Schema, permissions, RLS, staging seed.
3. Sidebar + inbox + ticket conversation UI (Help Desk chrome, source badges, notes).
4. HR privacy with a second IT login; automated test that IT cannot read HR notes (not only a UI hide).
5. Suggested replies + learning loop + seeded pair + fallback. Rehearse the exact path.
6. Faked inbox content (email/phone/API badges). No simulate button.
7. Time-allowing extras in the order listed above.
8. Playwright happy path, screenshots (desktop; measured timings in the PR, bar is PR #259), demo script dry run.
9. Separate second review pass: edge cases, UX, security (RLS especially), before Zach is asked to look.
10. Short retro; add any real review lesson to repo instructions.

PRs are small, into `v2.3-help-desk` only, with timings, screenshots, and prod-like seed notes. Do not open a PR to `main`.

## Rollback

Nothing in this work is allowed to touch production, so rollback is local to the release branch and staging:

- Do not merge the release branch to `main`.
- On staging, revert or drop the Help Desk migrations (tables, RLS, permissions, seed) with a down migration or a staging-only rollback script checked into the branch.
- Remove the sidebar entry by dropping the beta permission / feature flag; no orphan nav if the tables are gone.
- Delete the worktree (`/tmp/wt-help-desk/`). Leave `~/git-other/grayscale/canopy-hub` untouched.
- If a staging preview was deployed from the release branch, unpublish or leave it idle; do not promote it.

If mid-build the branch is messy, abandon it and start a fresh branch from `origin/main`. Never "fix forward" onto `main`.

## Risks

- Calendar is tight (start is 29 Nov afternoon; 4 Dec is the demo). Weekend slip eats the buffer week.
- RLS bugs would fail the live IT-login moment. Write the access-control test first.
- Model latency or outage would stall the AI moment without a seeded fallback.
- A faked inbox can look toy-like if we label it "simulated." Don't.
- Grok Build is the only coding path. Do not use Codex. Do not edit the existing canopy-hub working tree.
- Accidental merge or prod migration is the serious failure mode. The release-branch rule and rollback above exist to prevent it.

## References

- Plan and mockups: `/workspace/canopy-ticketing/plan/` (rename Requests → Help Desk in any new UI)
- Recordings notes: `/workspace/canopy-ticketing/yiorgos-recordings-notes.md`
- Plan PDF: `/workspace/canopy-ticketing/Canopy-Ticketing-Demo-Plan.pdf` (still says Requests; do not regenerate now)
