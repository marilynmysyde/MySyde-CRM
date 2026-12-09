import { useState } from 'react'

// Edit this list to add/update/remove links. Grouped sections render in this order.
// url: null renders as "Add link" placeholder for Marilyn to fill in later.
const LINK_GROUPS = [
  {
    label: 'MySyde — Core',
    links: [
      { name: 'Website (new platform, live 2026-11-28)', url: 'https://mysyde.com' },
      { name: 'Kiosk Landing Page', url: 'https://mysyde.com/kiosk' },
      { name: 'Kiosk Product Site', url: 'https://mysydekiosk.com' },
      { name: 'MySyde Connect (CRM)', url: 'https://crm.mysyde.com' },
      { name: 'MySyde Connect User Guide', url: 'https://claude.ai/code/artifact/c60a854d-0c69-4e9e-ab53-0d870e596593' },
      { name: 'Selling in MySyde Connect (sales cheat sheet)', url: 'https://claude.ai/code/artifact/3a3e7910-cd87-4c08-a055-82e144bb422d' },
      { name: 'Master Policies & Procedures', url: 'https://claude.ai/code/artifact/1d996ee4-4044-4cb1-9a76-3b549624205f', note: 'Drive mirror: docs.google.com/document/d/1MM63Z9FO6vpDzD6-0O6hdmt2wtf2g253za2t7iskNPI' },
    ],
  },
  {
    label: 'New Platform — Web App, Admin & Rollout',
    links: [
      { name: 'Roadmap — 4 phases, labels, who pays', url: 'https://claude.ai/artifact/NRB3VxbTaURGF9hLatf4Qa', note: 'Start here. Approved 2026-11-25. Phase 1: web + admin live on mysyde.com by Jan 8, 2027.' },
      { name: '[WEB] Public app — mysyde.com', url: 'https://mysyde.com', note: 'Live on mysyde.com since 2026-11-28 (switched from WordPress). next.mysyde.com still works.' },
      { name: '[WEB] User Guide — how mysyde.com works', url: 'https://claude.ai/artifact/Ea48KkaV32YhqB1rsxvZA2', note: 'Page-by-page tour + pre-launch fix list. Signed-in section to fill in together.' },
      { name: '[ADMIN] Control panel — admin.mysyde.com', url: 'https://admin.mysyde.com', note: 'Sign in as admin@mysyde.com. Password + 2-step code in 1Password ("MySyde Admin").' },
      { name: '[ADMIN] Playbook — admin how-tos, going live, restore a backup', url: 'https://claude.ai/artifact/UNHadeFaALGHLQ7HXYqxHj', note: 'Sign in, moderation, businesses + owners, user requests, release + rollback, backups. Added 2026-11-26.' },
      { name: '[TEST] Practice copy — staging.mysyde.com', url: 'https://staging.mysyde.com', note: 'Every change goes here first. Never share with the public or partners.' },
      { name: '[TEST] Daily automated tests (6am PT)', url: 'https://github.com/OurSyde/mysyde-monorepo/actions', note: 'Pick "e2e (TEST)". Green = sign up, search, endorse, owner edit, password reset all work on TEST.' },
      { name: 'Approved plan — costs, ownership, Plan B', url: 'https://claude.ai/artifact/Xz2NJCHzk7dwSFYYYtRJxE' },
      { name: '[ENGINE] Vercel — hosting', url: 'https://vercel.com/mysyde' },
      { name: '[ENGINE] Supabase — live database', url: 'https://supabase.com/dashboard/project/cjymwvyjlumwjcidxvca', note: 'Separate from the CRM’s database.' },
      { name: '[ENGINE] GitHub — the code', url: 'https://github.com/orgs/OurSyde/repositories' },
      { name: 'Dev team docs + runbook (GitHub)', url: 'https://github.com/OurSyde/mysyde-monorepo/tree/main/docs' },
      { name: 'New Platform Rollout (Drive folder — Matin’s quote)', url: 'https://drive.google.com/drive/folders/1FUMmtXHyFJEN9SanPttJPT-cxRphMXKQ', note: 'Matin’s Oct 14, 2026 quote. Superseded by the in-house plan, approved 2026-11-25.' },
    ],
  },
  {
    label: 'Morgan Hill Kiosk — Sales Assets',
    links: [
      { name: 'Morgan Hill Launch Assets (Drive folder)', url: 'https://drive.google.com/drive/folders/1pXsvXVM_HUfKFplQ7s1UnX-BFSVak0rb' },
      { name: 'Client Handout — 3 Ways to Get Seen (PDF)', url: 'https://drive.google.com/file/d/1W4RrzL7wkByoWIzdB2NMnPGaTfdszBnT/view', note: 'Client-facing. Real kiosk photo, top 3 placements + full à la carte pricing. Final design, 2026-09-03.' },
      { name: 'Bundle Packages (PDF)', url: 'https://drive.google.com/file/d/1p16xgnSIYG-UnC27OpxDYTViHShYxhle/view', note: 'Client-facing. All 5 packages, kept separate from the à la carte handout per Ricky’s request. Final design, 2026-09-03.' },
      { name: 'Internal Rep Close Sheet (PDF)', url: 'https://drive.google.com/file/d/1l9WSID8m18BtXkCG30OyCUSC1NBpfTG8/view', note: '⚠️ Internal only — has every scan-to-pay QR code + the live close workflow. Never hand this to a prospect.' },
      { name: 'Morgan Hill Sales Offer (PDF, brand v2) — RETIRED', url: null, note: 'Superseded 2026-09-03 by the Client Handout PDF above. Was: projects/active/morgan-hill-kiosk-launch/2026-08-14-morgan-hill-sales-offer.pdf' },
      { name: 'Advertiser Agreement (the one contract, every deal)', url: 'https://docs.google.com/document/d/1_zx9CS_G66DBV4rehMOBsuj10rlfkQHo6a3spmJg1bQ/edit', note: 'Replaces the old set of 5 package-specific contracts, retired 2026-09-01.' },
      { name: 'Creative Specs & Submission Guide (PDF)', url: 'https://drive.google.com/uc?export=download&id=1gi1HcWWZIojzV5oEJwHfLD35xMh2dPAN', note: 'v1.8 (2026-12-09). Attach to specs emails; advertisers email their art back.' },
      { name: 'Creative Submission Form', url: 'https://forms.gle/3WsFbG4hofW3XKXs7', note: 'Internal only. Advertisers get the Specs PDF and email art back.' },
      { name: 'Client Creative Intake (Drive folder — per-business art)', url: 'https://drive.google.com/drive/folders/127PWW5uYDH4nzaIHFBFnn3lLaJtX-RkX', note: 'Lives in the "Drive" shared drive (not My Drive) — one subfolder per advertiser, where their submitted art/files land.' },
      { name: 'Book a Kiosk Demo (Calendly — Sales)', url: 'https://calendly.com/digitalads-mysyde/30min' },
      { name: "Marilyn's Calendly", url: 'https://calendly.com/marilyn-mysyde' },
      { name: 'Exhibit A — Sales Compensation Plan v2', url: 'https://docs.google.com/document/d/1OyUNAdRrVRzwFhqfPlCVgEE5WQkxx_LljZkmc-VNvQY/edit' },
    ],
  },
  {
    label: 'Kiosk-Facing (Consumer)',
    links: [
      { name: 'Kiosk Side 1 — morganhill.mysyde.com', url: 'https://morganhill.mysyde.com', note: 'What the Side 1 (front) screen runs. Not phone-friendly yet — open on a desktop.' },
      { name: 'Kiosk Side 2 — morgan-hill.mysyde.com', url: 'https://morgan-hill.mysyde.com', note: 'What the Side 2 (back) screen runs. Not phone-friendly yet — open on a desktop.' },
      { name: 'Kiosk QR Landing — mysyde.com/kiosk', url: 'https://mysyde.com/kiosk', note: 'Both physical QR codes point here. Since 2026-11-29 a signup page on the new site; email joins MailerLite "User - Kiosk QR Signup" (Funnel 1).' },
      { name: 'Advertise-Here QR Landing — mysyde.com/advertise', url: 'https://mysyde.com/advertise', note: 'Wrap "Advertise Here" panel QR. Since 2026-11-29 a signup page on the new site; email joins MailerLite "Business - Kiosk QR" (Advertise Here workflow).' },
    ],
  },
  {
    label: 'Kiosk Operations, Contracts & Insurance',
    links: [
      { name: 'Insurance — Drive folder', url: 'https://drive.google.com/drive/folders/19_4t3XZDFeA8c9sR8MuDZ1-iN_N5FicV', note: 'Every current policy, certificate, and City endorsement. Broker: Carrie Hightower, 408-448-4667.' },
      { name: 'Insurance Register (what we carry + renewal dates)', url: 'https://docs.google.com/document/d/1gMj30fS5WUYCtu-aqIqR3F-aPxJ0NQUG8eRaD9ap9OI/edit', note: 'GL + kiosk property renews May 14, 2027 · Professional Liability auto-renews Nov 5, 2026 · kiosk address corrected to 50 E 3rd St' },
      { name: 'Kiosk Wrap Build (Drive folder — final designer package)', url: 'https://drive.google.com/drive/folders/17jH-rwhlqD3Hx2L1BObZujihYIxEUB9R', note: 'Start with the File Key. Final mockup: soft cloud gray, 2026-10-09.' },
      { name: 'Wrap File Key — FINAL', url: 'https://docs.google.com/document/d/1RE1UV7lV2UHbYOASg4exp3tuSVTD85MXYgTUNv5hJBE/edit' },
      { name: '[Hollister] DRAFT Revocable License', url: 'https://docs.google.com/document/d/1mOKIW2CRpE0q5kC2beVKoLGJe7vUadaDvT4bWJdq1jM/edit', note: 'Modeled on the signed City of Morgan Hill license. Sent to Ana Cortez 2026-10-09.' },
    ],
  },
  {
    label: 'Marketing Funnels (Mailerlite)',
    links: [
      { name: '1. Kiosk QR Welcome', url: 'https://dashboard.mailerlite.com/automations', note: 'ON, live since 2026-09-01 · triggered by the mysyde.com/kiosk popup' },
      { name: '2. General MySyde Interest', url: null, note: 'Not built yet — post-launch (Q4)' },
      { name: '3. Sales Nurture (from Drew)', url: 'https://dashboard.mailerlite.com/automations', note: 'ON, live · reply-to is digitalads@ (typo fixed, verified 2026-10-15) · no prospects added yet' },
      { name: '4. Advertiser Interest', url: 'https://dashboard.mailerlite.com/automations', note: 'ON, live since 2026-09-01 · triggered by the mysyde.com/advertise popup, 3 emails, Team MySyde → Drew handoff' },
      { name: '5. Active Advertiser Onboarding', url: 'https://dashboard.mailerlite.com/automations', note: 'ON, live · all 4 automations built (Onboarding, Creative Deadline Nudge, Launch Day, Renewal/Transition)' },
    ],
  },
  {
    label: 'Team & Onboarding',
    links: [
      { name: 'Onboarding Packet MASTER (Drive folder)', url: 'https://drive.google.com/drive/folders/1LN4jedfqsVdjXHHba2ESuXvFFO7lOjyB' },
      { name: 'Welcome to MySyde — Day 1 Guide', url: 'https://docs.google.com/document/d/15I8dGHZJ2GRc0yrqw4Rv8wI6ngU3UnJB3wjibDmMiDY/edit' },
      { name: 'Welcome Email Template', url: 'https://docs.google.com/document/d/1cdB2FagR4ZQIskUN_HtF3GDAbR582t0SWDkUNi5GADk/edit' },
      { name: 'CRM Walkthrough — 30-Min Script', url: 'https://docs.google.com/document/d/1V4exAnatKR-KjtXgsvdhHlV6YmJzDBrx-4CjUChbldg/edit' },
      { name: 'Andrew Becks — Onboarding (Drive folder)', url: 'https://drive.google.com/drive/folders/14FMWtKrVRA_cnVZAGiHJkaPyDqwoEiBs' },
    ],
  },
  {
    label: 'Tools & Logins',
    links: [
      { name: 'Mandoe (digital signage scheduler)', url: 'https://us.mandoemedia.com/welcome' },
      { name: 'Stripe Dashboard', url: null, note: 'Add once new bank account Stripe is set up' },
      { name: 'Mailerlite', url: 'https://app.mailerlite.com' },
      { name: 'Plann That', url: 'https://web.plannthat.com' },
      { name: 'Scalefusion (kiosk remote viewer/MDM)', url: 'https://app.scalefusion.com/users/sign_in', note: 'Login: marilyn@mysyde.com' },
      { name: 'PostHog (analytics)', url: 'https://app.posthog.com' },
      { name: 'WordPress (old mysyde.com, retired)', url: null, note: 'mysyde.com moved to the new platform 2026-11-28. GoDaddy WordPress hosting can be cancelled after a few weeks.' },
      { name: 'Canva', url: null, note: 'Add brand kit URL' },
      { name: 'GitHub — mysyde-crm', url: 'https://github.com/marilynmysyde/MySyde-CRM' },
      { name: 'Vercel Dashboard', url: 'https://vercel.com/dashboard' },
      { name: 'Supabase Dashboard', url: 'https://supabase.com/dashboard/project/wyguubkjefkefqosguio' },
    ],
  },
]

function CopyButton({ url }) {
  const [copied, setCopied] = useState(false)
  if (!url) return null
  return (
    <button
      onClick={() => {
        navigator.clipboard.writeText(url)
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }}
      className="text-xs font-semibold px-2 py-1 rounded border border-[#E5E7EB] text-[#6B7280] hover:bg-[#F9FAFB] hover:text-[#1D4ED8] transition-colors shrink-0"
      style={{ fontFamily: 'Manrope, sans-serif' }}
      title="Copy link"
    >
      {copied ? 'Copied!' : 'Copy'}
    </button>
  )
}

function LinkRow({ link }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#E5E7EB] last:border-b-0">
      <div className="min-w-0">
        <p className="text-sm font-medium text-[#111827] truncate" style={{ fontFamily: 'Manrope, sans-serif' }}>
          {link.name}
        </p>
        {link.url ? (
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-[#1D4ED8] hover:underline truncate block"
          >
            {link.url}
          </a>
        ) : (
          <p className="text-xs text-[#6B7280] italic truncate">{link.note ?? 'Link not set yet'}</p>
        )}
        {link.url && link.note && (
          <p className="text-[11px] text-[#6B7280] truncate mt-0.5">{link.note}</p>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <CopyButton url={link.url} />
        {link.url && (
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className="text-xs font-semibold px-2 py-1 rounded bg-[#1D4ED8] text-white hover:bg-[#1E40AF] transition-colors"
            style={{ fontFamily: 'Manrope, sans-serif' }}
          >
            Open
          </a>
        )}
      </div>
    </div>
  )
}

export default function Links() {
  return (
    <div className="max-w-3xl mx-auto px-4 py-8">
      <h1 className="text-2xl font-extrabold text-[#111827] mb-1" style={{ fontFamily: 'Manrope, sans-serif' }}>
        Links
      </h1>
      <p className="text-sm text-[#6B7280] mb-6" style={{ fontFamily: 'Manrope, sans-serif' }}>
        Every kiosk + MySyde link the field team needs, in one place. Edit <code className="text-xs bg-[#F9FAFB] px-1 py-0.5 rounded">src/pages/Links.jsx</code> to add or update.
      </p>

      {LINK_GROUPS.map((group) => (
        <div key={group.label} className="mb-6">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[#6B7280] mb-2 px-1" style={{ fontFamily: 'Manrope, sans-serif' }}>
            {group.label}
          </h2>
          <div className="bg-white rounded-[14px] border border-[#E5E7EB] overflow-hidden">
            {group.links.map((link) => (
              <LinkRow key={link.name} link={link} />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
