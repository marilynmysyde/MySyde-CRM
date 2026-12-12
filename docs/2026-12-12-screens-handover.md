# Handover: in-house kiosk screen system (replacing Mandoe + Scalefusion)

Written 2026-12-12. Paste or open this as the first message of a new Claude Code thread on Marilyn's laptop.

## Decision (Marilyn, Dec 11)

MySyde runs its own kiosk screen system with no outside signage tools. Mandoe (ad scheduler) and Scalefusion (Windows lockdown + remote view) are being dropped after months of admin-panel problems and slow or no support. **Mandoe's license ends Dec 19.** Don't propose another signage vendor.

## How the kiosk works today

- Each kiosk has two independent 49″ portrait screens, 2160 × 3840: Side 1 (front) and Side 2 (back), each sold as separate ad space.
- Mandoe sent one media player per side. Its layout has three zones:
  - top banner, 2160 × 768, 7-second rotation
  - middle, 2160 × 2304: our kiosk app by URL (Side 1 is https://morganhill.mysyde.com, Side 2 is https://morgan-hill.mysyde.com), or a full takeover ad
  - bottom banner, 2160 × 768
- Specs are in "MySyde Creative Specs Guide (v1.8, 12-9-26)" in Drive.
- Scalefusion locks the Windows device down (hides Settings and the taskbar from the public) and gives remote view. Nothing else is needed from it.

## Already built

Repo `marilynmysyde/MySyde-CRM`, branch `claude/intelligent-ramanujan-n2rhla`. Not merged, not deployed.

- `/play/<screen key>` (`src/pages/Player.jsx`): the full-screen player per side.
  - Same three zones; the kiosk app sits in an iframe in the middle.
  - Takeovers show only after a minute with no touches; a tap closes them.
  - Checks in every minute with proof-of-play counts and keeps playing offline.
  - "Reload screen" from the CRM works. `?preview=1` shows it without counting plays.
- Screens tab (`src/pages/Screens.jsx`): online/offline, now playing, reload, player links, ad upload with size checks, on/off, 30-day plays.
- `supabase/2026-12-11-screens.sql`: **not run yet.** It's for the CRM Supabase project `wyguubkjefkefqosguio`.
- The plan to replace Scalefusion: Windows built-in kiosk mode (Assigned Access) running Edge full screen on the player link (needs Windows **Pro**), plus Quick Assist or Chrome Remote Desktop for emergencies.
- Tested: a headless browser test with fake ads passed (layout, rotation, takeover timing, tap hold-off, play counts). The Screens tab hasn't been clicked through with a real login.

## Do now, in Marilyn's Chrome (she's logged into Mandoe and Scalefusion)

1. **Mandoe:**
   - player model and operating system (Windows or Android)
   - whether MySyde owns the players or must return them (look for lease, rental or return wording)
   - whether a layout can be one full-screen web zone (so we can test our player on the real screen before the 19th)
   - monthly cost
   - what happens to the screens when the license ends
2. **Scalefusion:**
   - which devices are enrolled (the Mandoe players, or a separate PC?)
   - Windows edition
   - what the lockdown profile is locked to
   - whether removing a device keeps or wipes the lockdown
3. Report back in plain words: do we need new hardware before Dec 19, yes or no.

## Findings (checked 2026-12-11 in Mandoe, Scalefusion and Gmail)

**Answer: no new hardware is needed before Dec 19.**

- **There are no Mandoe boxes.** Each side runs on one of the kiosk's own two internal PCs. Mandoe is only a Windows app on them (`%LocalAppData%\Programs\ids-player\Instant_Digital_Signage.exe`). The note above saying "Mandoe sent one media player per side" is wrong.
- **The PCs:** Windows 10 Pro, build 19045 (22H2), Intel x64. Ricky found in May 2026 that the processor can't take Windows 11. Pro means Windows' built-in kiosk mode (Assigned Access) is available.
- **Ownership:** no lease, rental or return wording in any Mandoe or Embedded Works email. What MySyde bought from Mandoe was software licenses only.
- **Mandoe cost:** 2 × 12-month licenses at $425 per side per year ($850/yr, about $35/month per side), bought through Embedded Works (Rich Amparo), quote Dec 22, 2025, keys sent Jan 23, 2026.
- **When the license ends:** Mandoe stops being able to schedule or play. The PCs stay ours. Before then, Scalefusion's lockdown must be changed, because it is locked to the Mandoe app.
- **Full-screen web zone in Mandoe:** possible (its "HTML page" widget once took over the whole screen by accident). But we don't need it: we can open the `/play` link in Edge on the PC itself.
- **Scalefusion:** 2 devices enrolled, `QS_kiosk-01` and `QS_kiosk-02`, both these kiosk PCs, both online. Enrolled by Rich at Embedded Works, Kiosk mode, profile "QuickStart-Windows", Single App Mode locked to the Mandoe player. Cost $60 per device per year ($120/yr), paid Apr 21, 2026.
- **Removing a device from Scalefusion:** expected to lift the lockdown, since the Scalefusion agent applies it. Not tested. Set up Windows kiosk mode first, then remove.
- In Dec 2025 Rich suggested the same fallback we plan now: Windows kiosk mode with Edge on a web page.

## Then

- Run `/code-review` plus 2 verifier agents on the branch (Marilyn's rule before anything goes to TEST).
- Walk Marilyn through running the SQL file, merging, deploying, and promoting in Vercel (pushing alone doesn't go live).
- Add the "Morgan Hill · Side 1" and "Side 2" screens, preview them on the laptop, then put one real side on our player while Mandoe still runs the other.

## Review (2026-12-11): done, fixes applied

`/code-review` plus 3 checker agents (intent, breakage, database). Fixed on this branch:
- Plays are now counted only once an ad has actually loaded. A broken file no longer loops and fakes plays, and a lone banner image retries after an outage.
- The kiosk app iframe is sandboxed, so it can't navigate the screen away from the player. It reloads itself after an internet outage.
- The screen reloads itself 30 seconds after a crash. Pending play counts survive a restart. It checks in straight away on load. A screen removed in the CRM stops playing.
- Database: the heartbeat can't be broken by a bad play entry. Play counts only go to ads meant for that screen, capped at 1,200 per ad per hour. Ad files can be deleted properly (storage read policy). The bucket only accepts image and video types.
- Screens tab: the reload button reports failures, a network blip no longer shows "setup needed", and colors are on the brand palette.

The database checker confirmed the SQL is safe: it only adds new things and touches no existing tables. Rollback SQL is in its report (drop the 3 storage policies, the bucket, the 2 functions, the view and the 3 tables).

## Still open after review

1. **Idle detection needs one line in the kiosk app** (platform repo `OurSyde/mysyde-monorepo`). It should post `parent.postMessage({type:'mysyde:activity'}, '*')` on every pointerdown/keydown. Without it, someone who keeps using the app past the takeover interval can be interrupted by a takeover. The player already listens for it.
2. **Check the kiosk app inside the player on TEST:** map, search, the on-screen keyboard, and any outbound links. The new sandbox blocks pop-ups, new tabs and alert dialogs.
3. **Offline after a reboot:** there's no service worker yet. If the PC restarts while the internet is down, the page itself can't load. Fine while the internet is stable; worth adding later.
4. Known trade-off: if an ad's side or kiosk is edited, plays waiting to be sent for its old side are dropped.

## Open risks

- Unknown whether morganhill.mysyde.com allows being shown inside another page. If the middle is blank, that's a header change in the platform repo (`OurSyde/mysyde-monorepo`).
- Videos over 50 MB may be refused by our Supabase plan; the spec allows 100 MB takeovers.
