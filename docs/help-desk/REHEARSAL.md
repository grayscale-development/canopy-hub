# Help Desk rehearsal: 12–15 minutes

Before starting, reset the local demo using [DEMO.md](DEMO.md), start the app with the fake provider, and sign in at `/login` as `andrew.bird@canopy.test`. Have this exact text ready to paste:

> Hi Jordan, please upload the completed garnishment packet in the employee portal under Pay → Garnishments. HR will confirm with payroll within 1 business day.

**0–2 minutes — Inbox.** Open **Help Desk**. Say: “Andrew leads HR and Finance, so his inbox contains those teams' tickets. The source labels show how the requests arrived.” Show **Unassigned** and **My Open**, then click **Pending** under **Tickets**. Say: “Views and teams work together.” Click **Finance** under **Teams** and show the empty result. Click **All** under **Tickets**, then show the Finance rows. Click **All teams** under **Teams** to return to the full inbox.

**2–5 minutes — Suggest and edit.** Open **Wage garnishment packet — Jordan Hale** (1001). Say: “Milo suggests a starting reply; the agent decides what to send.” The seeded suggestion is already visible; click **Edit**, replace the composer text with the prepared sentence, and click **Send**. Point to “Saved. Help Desk will use your wording next time.” Say: “The edited answer is saved as a correction.”

**5–7 minutes — Learn.** Click **All tickets**, open **Wage garnishment packet — Riley Chen** (1002), and show the suggestion. Say: “A similar ticket now uses Andrew's wording, adapted to Riley. The attribution shows which edit informed it.” Point to the text and attribution.

**7–9 minutes — Work the ticket.** In the **Ticket** panel, change **Priority** to Urgent and click **Save ticket**. Point to the saved value and **Saved** confirmation; reload to show it persisted. In **Reply or note**, select **Internal note**, type `Follow up with payroll tomorrow.`, and click **Send**. Say: “Agents can maintain ticket fields and keep an internal note alongside public replies.”

**9–12 minutes — Privacy.** Click **Switch to Theo Nash** in the header. Say: “Theo is a separate IT user. Access is enforced by the database.” Open **Laptop access — Sam Ortiz** (1003). Point out the IT conversation and absence of HR's benefits note. Visit `/help-desk/1001`: it is unavailable to Theo. Say: “Sharing a ticket does not share the HR conversation.”

**12–15 minutes — Compare and close.** Click **Switch to Andrew Bird**, open 1003 from the inbox, and show the HR note beginning “HR only: Sam has a private benefits question.” Say: “Andrew can see HR's part; Theo can only see IT's part. Suggestions learn from agent edits without sharing the private thread.” Leave time for questions.

If a suggestion does not appear, say “the model is slow today, here is the same moment from this morning” and show `docs/help-desk/screenshots/` 02–04 (learning) and 06–07 (privacy). Reset with the local fixture command before every rehearsal; it clears the demo tickets, messages, and corrections and restores the demo users. Record a backup of the learning and privacy beats once the browser run passes.
