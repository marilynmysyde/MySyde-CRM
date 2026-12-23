import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatDistanceToNow } from 'date-fns'
import { supabase } from '../lib/supabase'
import { FIT_EDGES, FIT_MAX } from '../lib/screenFit'

// ─────────────────────────────────────────────────────────────────────────────
// Screens: our own kiosk ad system (replaces Mandoe + Scalefusion).
//   • Screens: each kiosk side, online/offline, what's playing, reload, player link
//   • Screen ads: upload banners + takeovers, schedule them, see plays (30 days)
// Needs supabase/2026-12-11-screens.sql to have been run once.
// ─────────────────────────────────────────────────────────────────────────────

const ZONES = {
  top:    { label: 'Top banner',      size: [2160, 768]  },
  bottom: { label: 'Bottom banner',   size: [2160, 768]  },
  middle: { label: 'Middle takeover', size: [2160, 2304] },
}
const ZONE_FROM_PLACEMENT = { top_banner: 'top', bottom_banner: 'bottom', middle_takeover: 'middle' }
const SIDES = { screen_1: 'Side 1 (front)', screen_2: 'Side 2 (back)', both: 'Both sides' }
const ONLINE_MS = 3 * 60_000
const BIG_FILE_MB = 50

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })

function playerUrl(screen, preview = false) {
  return `${window.location.origin}/play/${screen.screen_key}${preview ? '?preview=1' : ''}`
}

function isOnline(screen, now) {
  return screen.last_seen_at && now - new Date(screen.last_seen_at).getTime() < ONLINE_MS
}

function adState(ad) {
  const t = today()
  if (!ad.active) return { label: 'Off', cls: 'bg-[#F9FAFB] text-[#6B7280]' }
  if (ad.run_start && ad.run_start > t) return { label: 'Scheduled', cls: 'bg-[#1D4ED8]/10 text-[#1D4ED8]' }
  if (ad.run_end && ad.run_end < t) return { label: 'Ended', cls: 'bg-[#F9FAFB] text-[#6B7280]' }
  if (ad.deals?.stage === 'closed_lost') return { label: 'Deal lost', cls: 'bg-[#E11D48]/10 text-[#E11D48]' }
  return { label: 'Playing', cls: 'bg-[#10B981]/10 text-[#10B981]' }
}

function fmtDate(d) {
  return d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : null
}

const inputCls = 'w-full border border-[#E5E7EB] rounded-[8px] px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#1D4ED8]'
const labelCls = 'block text-xs font-semibold text-[#6B7280] mb-1'
const btnPrimary = 'bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-sm font-semibold px-3 py-1.5 rounded-[8px] transition-colors disabled:opacity-50'
const btnGhost = 'text-sm text-[#6B7280] hover:text-[#1D4ED8] border border-[#E5E7EB] hover:border-[#1D4ED8] px-3 py-1.5 rounded-[8px] transition-colors bg-white'

// ─── Page ────────────────────────────────────────────────────────────────────

export default function Screens() {
  const [screens, setScreens] = useState([])
  const [ads, setAds]         = useState([])
  const [plays, setPlays]     = useState({})
  const [kiosks, setKiosks]   = useState([])
  const [deals, setDeals]     = useState([])
  const [setupNeeded, setSetupNeeded] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [showAddScreen, setShowAddScreen] = useState(false)
  const [editScreen, setEditScreen] = useState(null)
  const [showUpload, setShowUpload] = useState(false)
  const [zoneFilter, setZoneFilter] = useState('all')
  const [now, setNow] = useState(() => Date.now())

  const load = useCallback(async () => {
    const [s, a, p, k, d] = await Promise.all([
      supabase.from('screens').select('*, kiosks(name)').order('created_at'),
      supabase.from('screen_ads').select('*, deals(title, stage), kiosks(name)').order('zone').order('sort_order').order('created_at'),
      supabase.from('screen_ad_plays_30d').select('ad_id, plays'),
      supabase.from('kiosks').select('id, name').order('name'),
      supabase.from('deals').select('id, title, placement_type, screen, run_start, run_end, stage, kiosk_id')
        .not('stage', 'eq', 'closed_lost').order('created_at', { ascending: false }),
    ])
    // Only a missing table means the SQL hasn't been run; anything else is a
    // passing network or login problem, shown as a load error instead.
    const missing = e => e && (['42P01', 'PGRST205'].includes(e.code) || /does not exist|could not find the table/i.test(e.message ?? ''))
    setSetupNeeded(Boolean(missing(s.error) || missing(a.error)))
    setLoadError(!missing(s.error) && !missing(a.error) && Boolean(s.error || a.error))
    setScreens(s.data ?? [])
    setAds(a.data ?? [])
    setPlays(Object.fromEntries((p.data ?? []).map(r => [r.ad_id, r.plays])))
    setKiosks(k.data ?? [])
    setDeals(d.data ?? [])
    setLoading(false)
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load()
    // Refresh online/offline every 30 seconds.
    const t = setInterval(() => { load(); setNow(Date.now()) }, 30_000)
    return () => clearInterval(t)
  }, [load])

  const adTitles = useMemo(() => Object.fromEntries(ads.map(a => [a.id, a.title])), [ads])
  const visibleAds = zoneFilter === 'all' ? ads : ads.filter(a => a.zone === zoneFilter)

  async function requestReload(screen) {
    const at = new Date().toISOString()
    setNow(Date.now())
    setScreens(list => list.map(s => s.id === screen.id ? { ...s, reload_requested_at: at } : s))
    const { error } = await supabase.from('screens').update({ reload_requested_at: at }).eq('id', screen.id)
    if (error) { alert(`Couldn't send the reload: ${error.message}`); load() }
  }

  async function updateAd(ad, patch) {
    setAds(list => list.map(a => a.id === ad.id ? { ...a, ...patch } : a))
    const { error } = await supabase.from('screen_ads').update(patch).eq('id', ad.id)
    if (error) { alert(`Couldn't save: ${error.message}`); load() }
  }

  async function deleteAd(ad) {
    if (!confirm(`Delete "${ad.title}" from the screens? Its play history is deleted too.`)) return
    const { error } = await supabase.from('screen_ads').delete().eq('id', ad.id)
    if (error) { alert(`Couldn't delete: ${error.message}`); return }
    if (ad.file_path) await supabase.storage.from('screen-ads').remove([ad.file_path])
    setAds(list => list.filter(a => a.id !== ad.id))
  }

  return (
    <div className="p-6 max-w-6xl mx-auto text-[#111827]">
      <div className="flex items-start justify-between gap-4 mb-6 flex-wrap">
        <div>
          <h1 className="text-xl font-extrabold">Screens</h1>
          <p className="text-sm text-[#6B7280] mt-0.5">
            Our own kiosk ad player. Banners, takeovers and proof of play, with no outside tools.
          </p>
        </div>
        {loading && <span className="text-xs text-[#6B7280]">Loading…</span>}
      </div>

      {setupNeeded && !loading && (
        <div className="mb-6 rounded-[14px] border border-[#F59E0B] bg-[#F59E0B]/10 p-4 text-sm">
          <p className="font-bold">One-time setup needed</p>
          <p className="mt-1 text-[#111827]/80">
            Run <code className="font-mono text-xs bg-white px-1 py-0.5 rounded">supabase/2026-12-11-screens.sql</code> in
            the Supabase SQL editor (CRM project), then reload this page.
          </p>
        </div>
      )}

      {loadError && !loading && (
        <div className="mb-6 rounded-[14px] border border-[#E11D48] bg-[#E11D48]/10 p-4 text-sm">
          Couldn't load the screens just now. It retries every 30 seconds; reload the page if this stays.
        </div>
      )}

      {/* ── Screens ─────────────────────────────────────────────────── */}
      <section className="mb-10">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold uppercase tracking-wide text-[#6B7280]">Kiosk screens</h2>
          <button className={btnPrimary} onClick={() => setShowAddScreen(true)} disabled={setupNeeded}>+ Add screen</button>
        </div>

        {screens.length === 0 && !loading && (
          <div className="bg-white rounded-[14px] border border-[#E5E7EB] p-6 text-sm text-[#6B7280]">
            No screens yet. Add one per kiosk side (Side 1 front, Side 2 back), then open its player link on that screen.
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          {screens.map(screen => {
            const online = isOnline(screen, now)
            const np = screen.now_playing ?? {}
            return (
              <div key={screen.id} className="bg-white rounded-[14px] border border-[#E5E7EB] p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-bold truncate">{screen.name}</p>
                    <p className="text-xs text-[#6B7280]">
                      {screen.kiosks?.name ?? 'No kiosk'} · {SIDES[screen.side]}
                    </p>
                  </div>
                  <span className={`shrink-0 inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full ${
                    online ? 'bg-[#10B981]/10 text-[#10B981]' : 'bg-[#E11D48]/10 text-[#E11D48]'}`}>
                    <span className={`w-2 h-2 rounded-full ${online ? 'bg-[#10B981]' : 'bg-[#E11D48]'}`} />
                    {online ? 'Online' : 'Offline'}
                  </span>
                </div>

                <p className="text-xs text-[#6B7280] mt-2">
                  {screen.last_seen_at
                    ? `Last check-in ${formatDistanceToNow(new Date(screen.last_seen_at), { addSuffix: true })}`
                    : 'Has never checked in. Open the player link on the screen.'}
                </p>

                {screen.last_seen_at && (
                  <div className="mt-3 text-xs space-y-1">
                    <p><span className="text-[#6B7280]">Top: </span>{adTitles[np.top] ?? '—'}</p>
                    <p><span className="text-[#6B7280]">Middle: </span>{np.takeover ? `Takeover: ${adTitles[np.takeover] ?? 'ad'}` : 'Kiosk app'}</p>
                    <p><span className="text-[#6B7280]">Bottom: </span>{adTitles[np.bottom] ?? '—'}</p>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 mt-4">
                  <a className={btnGhost} href={playerUrl(screen, true)} target="_blank" rel="noreferrer">Preview</a>
                  <button className={btnGhost} onClick={() => navigator.clipboard?.writeText(playerUrl(screen))}>
                    Copy player link
                  </button>
                  <button className={btnGhost} onClick={() => requestReload(screen)}>Reload screen</button>
                  <button className={btnGhost} onClick={() => setEditScreen(screen)}>Settings</button>
                </div>
                {screen.reload_requested_at && now - new Date(screen.reload_requested_at).getTime() < 2 * 60_000 && (
                  <p className="text-xs text-[#6B7280] mt-2">Reload sent. The screen picks it up within a minute.</p>
                )}
              </div>
            )
          })}
        </div>
      </section>

      {/* ── Ads ─────────────────────────────────────────────────────── */}
      <section>
        <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
          <h2 className="text-sm font-bold uppercase tracking-wide text-[#6B7280]">Screen ads</h2>
          <div className="flex items-center gap-2 flex-wrap">
            {['all', 'top', 'middle', 'bottom'].map(z => (
              <button key={z} onClick={() => setZoneFilter(z)}
                className={`text-xs px-3 py-1.5 rounded-full font-semibold transition-colors ${
                  zoneFilter === z ? 'bg-[#1D4ED8] text-white'
                    : 'bg-white border border-[#E5E7EB] text-[#6B7280] hover:border-[#1D4ED8] hover:text-[#1D4ED8]'}`}>
                {z === 'all' ? 'All' : ZONES[z].label}
              </button>
            ))}
            <button className={btnPrimary} onClick={() => setShowUpload(true)} disabled={setupNeeded}>+ Upload ad</button>
          </div>
        </div>

        <div className="bg-white rounded-[14px] border border-[#E5E7EB] overflow-hidden">
          {visibleAds.length === 0 && (
            <p className="text-center py-10 text-sm text-[#6B7280]">No ads here yet.</p>
          )}
          {visibleAds.map((ad, i) => {
            const st = adState(ad)
            return (
              <div key={ad.id} className={`flex items-center gap-4 px-4 py-3 ${i ? 'border-t border-[#E5E7EB]' : ''}`}>
                <div className={`shrink-0 bg-[#111827] rounded overflow-hidden ${ad.zone === 'middle' ? 'w-16 h-[68px]' : 'w-28 h-10'}`}>
                  {ad.media_type === 'video'
                    ? <video src={ad.file_url} muted preload="metadata" className="w-full h-full object-cover" />
                    : <img src={ad.file_url} alt="" className="w-full h-full object-cover" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold truncate">
                    {ad.title}
                    {ad.is_house && <span className="ml-2 text-[10px] font-bold uppercase text-[#F59E0B]">House</span>}
                  </p>
                  <p className="text-xs text-[#6B7280] truncate">
                    {ZONES[ad.zone].label} · {SIDES[ad.screen]} · {ad.kiosks?.name ?? 'All kiosks'}
                    {(ad.run_start || ad.run_end) && ` · ${fmtDate(ad.run_start) ?? 'now'} to ${fmtDate(ad.run_end) ?? 'open'}`}
                    {ad.deals?.title && ` · Deal: ${ad.deals.title}`}
                  </p>
                </div>
                <div className="text-right shrink-0 w-24">
                  <p className="text-sm font-bold">{(plays[ad.id] ?? 0).toLocaleString()}</p>
                  <p className="text-[10px] uppercase tracking-wide text-[#6B7280]">plays · 30 days</p>
                </div>
                <span className={`shrink-0 text-xs font-semibold px-2.5 py-1 rounded-full w-20 text-center ${st.cls}`}>{st.label}</span>
                <div className="shrink-0 flex gap-2">
                  <button className={btnGhost} onClick={() => updateAd(ad, { active: !ad.active })}>
                    {ad.active ? 'Turn off' : 'Turn on'}
                  </button>
                  <button className="text-sm text-[#E11D48] hover:underline px-1" onClick={() => deleteAd(ad)}>Delete</button>
                </div>
              </div>
            )
          })}
        </div>
        <p className="text-xs text-[#6B7280] mt-2">
          An ad plays when it is on, inside its dates and meant for that side. House ads only fill a zone with no paid ads.
          Changes reach the screens within a minute.
        </p>
      </section>

      {(showAddScreen || editScreen) && (
        <ScreenModal
          screen={editScreen}
          kiosks={kiosks}
          onClose={() => { setShowAddScreen(false); setEditScreen(null) }}
          onSaved={() => { setShowAddScreen(false); setEditScreen(null); load() }}
        />
      )}
      {showUpload && (
        <UploadModal
          kiosks={kiosks}
          deals={deals}
          onClose={() => setShowUpload(false)}
          onSaved={() => { setShowUpload(false); load() }}
        />
      )}
    </div>
  )
}

// ─── Add / edit a screen ─────────────────────────────────────────────────────

function ScreenModal({ screen, kiosks, onClose, onSaved }) {
  // The margin columns come from supabase/2026-12-23-screen-fit.sql. Without them,
  // leave margins out so every other setting still saves.
  const hasFit = Boolean(screen && 'fit_top' in screen)
  const [form, setForm] = useState(() => ({
    name:               screen?.name ?? '',
    kiosk_id:           screen?.kiosk_id ?? kiosks[0]?.id ?? '',
    side:               screen?.side ?? 'screen_1',
    app_url:            screen?.app_url ?? '',
    banner_seconds:     screen?.banner_seconds ?? 7,
    takeover_every_sec: screen?.takeover_every_sec ?? 60,
    takeover_seconds:   screen?.takeover_seconds ?? 10,
    ...(hasFit && Object.fromEntries(FIT_EDGES.map(k => [`fit_${k}`, screen[`fit_${k}`]]))),
  }))
  const [saving, setSaving] = useState(false)
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  async function save(e) {
    e.preventDefault()
    setSaving(true)
    const row = {
      ...form,
      kiosk_id: form.kiosk_id || null,
      app_url: form.app_url.trim() || null,
      banner_seconds: Number(form.banner_seconds),
      takeover_every_sec: Number(form.takeover_every_sec),
      takeover_seconds: Number(form.takeover_seconds),
      ...(hasFit && Object.fromEntries(FIT_EDGES.map(k => [`fit_${k}`, Number(form[`fit_${k}`])]))),
    }
    const { error } = screen
      ? await supabase.from('screens').update(row).eq('id', screen.id)
      : await supabase.from('screens').insert(row)
    setSaving(false)
    if (error) { alert(`Couldn't save: ${error.message}`); return }
    onSaved()
  }

  async function remove() {
    if (!confirm(`Remove "${screen.name}"? Its player link stops working and its play history is deleted.`)) return
    const { error } = await supabase.from('screens').delete().eq('id', screen.id)
    if (error) { alert(`Couldn't remove: ${error.message}`); return }
    onSaved()
  }

  return (
    <Modal title={screen ? 'Screen settings' : 'Add a screen'} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div>
          <label className={labelCls}>Name</label>
          <input className={inputCls} required value={form.name} onChange={e => set('name', e.target.value)}
                 placeholder="Morgan Hill · Side 1 (front)" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Kiosk</label>
            <select className={inputCls} value={form.kiosk_id} onChange={e => set('kiosk_id', e.target.value)}>
              <option value="">No kiosk</option>
              {kiosks.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Side</label>
            <select className={inputCls} value={form.side} onChange={e => set('side', e.target.value)}>
              <option value="screen_1">{SIDES.screen_1}</option>
              <option value="screen_2">{SIDES.screen_2}</option>
            </select>
          </div>
        </div>
        <div>
          <label className={labelCls}>Kiosk app in the middle (web address)</label>
          <input className={inputCls} type="url" value={form.app_url} onChange={e => set('app_url', e.target.value)}
                 placeholder="https://morganhill.mysyde.com" />
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={labelCls}>Banner seconds</label>
            <input className={inputCls} type="number" min={3} max={60} value={form.banner_seconds}
                   onChange={e => set('banner_seconds', e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Takeover every (sec)</label>
            <input className={inputCls} type="number" min={15} max={3600} value={form.takeover_every_sec}
                   onChange={e => set('takeover_every_sec', e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Takeover lasts (sec)</label>
            <input className={inputCls} type="number" min={3} max={60} value={form.takeover_seconds}
                   onChange={e => set('takeover_seconds', e.target.value)} />
          </div>
        </div>
        <p className="text-xs text-[#6B7280]">
          A takeover only shows when nobody has touched the screen for the "every" time. A tap closes it.
        </p>
        {hasFit && <div>
          <p className={labelCls}>Picture margins (%)</p>
          <div className="grid grid-cols-4 gap-3">
            {FIT_EDGES.map(k => (
              <label key={k} className="text-xs text-[#6B7280] capitalize">
                {k}
                <input className={inputCls} type="number" min={0} max={FIT_MAX} step={0.01} value={form[`fit_${k}`]}
                       onChange={e => set(`fit_${k}`, e.target.value)} />
              </label>
            ))}
          </div>
          <p className="text-xs text-[#6B7280] mt-1">
            Only for a screen that cuts off the edges of the picture: raise the side that's cut off. 0 = full screen.
            The screen picks it up within a minute. If nothing moves, press Reload screen once.
          </p>
        </div>}
        <div className="flex justify-between pt-2">
          {screen ? <button type="button" className="text-sm text-[#E11D48] hover:underline" onClick={remove}>Remove screen</button> : <span />}
          <div className="flex gap-2">
            <button type="button" className={btnGhost} onClick={onClose}>Cancel</button>
            <button className={btnPrimary} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      </form>
    </Modal>
  )
}

// ─── Upload an ad ────────────────────────────────────────────────────────────

function readSize(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file)
    const done = size => { URL.revokeObjectURL(url); resolve(size) }
    if (file.type.startsWith('video/')) {
      const v = document.createElement('video')
      v.onloadedmetadata = () => done([v.videoWidth, v.videoHeight])
      v.onerror = () => done(null)
      v.src = url
    } else {
      const img = new Image()
      img.onload = () => done([img.naturalWidth, img.naturalHeight])
      img.onerror = () => done(null)
      img.src = url
    }
  })
}

function UploadModal({ kiosks, deals, onClose, onSaved }) {
  const [form, setForm] = useState({
    title: '', deal_id: '', zone: 'top', screen: 'both', kiosk_id: '',
    run_start: '', run_end: '', seconds: '', is_house: false,
  })
  const [file, setFile] = useState(null)
  const [size, setSize] = useState(null)
  const [saving, setSaving] = useState(false)
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  // Picking a deal fills in what we already know about it.
  function pickDeal(id) {
    const d = deals.find(x => x.id === id)
    setForm(f => ({
      ...f,
      deal_id:   id,
      title:     f.title || d?.title || '',
      zone:      ZONE_FROM_PLACEMENT[d?.placement_type] ?? f.zone,
      screen:    d?.screen ?? f.screen,
      kiosk_id:  d?.kiosk_id ?? f.kiosk_id,
      run_start: d?.run_start ?? f.run_start,
      run_end:   d?.run_end ?? f.run_end,
      is_house:  id ? false : f.is_house,
    }))
  }

  async function pickFile(f) {
    setFile(f)
    setSize(f ? await readSize(f) : null)
    if (f && !form.title) set('title', f.name.replace(/\.[^.]+$/, ''))
  }

  const [wantW, wantH] = ZONES[form.zone].size
  const sizeOff = size && (size[0] !== wantW || size[1] !== wantH)
  const tooBig = file && file.size > BIG_FILE_MB * 1024 * 1024

  async function save(e) {
    e.preventDefault()
    if (!file) return
    setSaving(true)
    const ext = file.name.split('.').pop()?.toLowerCase() || 'bin'
    const path = `${form.zone}/${crypto.randomUUID()}.${ext}`
    const up = await supabase.storage.from('screen-ads').upload(path, file, {
      contentType: file.type, cacheControl: '31536000',
    })
    if (up.error) { setSaving(false); alert(`Upload failed: ${up.error.message}`); return }
    const { data: pub } = supabase.storage.from('screen-ads').getPublicUrl(path)

    const { error } = await supabase.from('screen_ads').insert({
      title:      form.title.trim() || file.name,
      deal_id:    form.deal_id || null,
      kiosk_id:   form.kiosk_id || null,
      zone:       form.zone,
      screen:     form.screen,
      file_url:   pub.publicUrl,
      file_path:  path,
      media_type: file.type.startsWith('video/') ? 'video' : 'image',
      seconds:    form.seconds ? Number(form.seconds) : null,
      run_start:  form.run_start || null,
      run_end:    form.run_end || null,
      is_house:   form.is_house,
    })
    setSaving(false)
    if (error) {
      await supabase.storage.from('screen-ads').remove([path])
      alert(`Couldn't save: ${error.message}`)
      return
    }
    onSaved()
  }

  const adDeals = deals.filter(d => ['top_banner', 'bottom_banner', 'middle_takeover', 'package'].includes(d.placement_type))

  return (
    <Modal title="Upload a screen ad" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div>
          <label className={labelCls}>Deal (optional)</label>
          <select className={inputCls} value={form.deal_id} onChange={e => pickDeal(e.target.value)}>
            <option value="">No deal (house ad or community)</option>
            {adDeals.map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Where</label>
            <select className={inputCls} value={form.zone} onChange={e => set('zone', e.target.value)}>
              {Object.entries(ZONES).map(([k, z]) => <option key={k} value={k}>{z.label}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Which side</label>
            <select className={inputCls} value={form.screen} onChange={e => set('screen', e.target.value)}>
              {Object.entries(SIDES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label className={labelCls}>File ({wantW} × {wantH} px · JPG, PNG, WebP or MP4)</label>
          <input className={inputCls} type="file" required accept="image/jpeg,image/png,image/webp,video/mp4"
                 onChange={e => pickFile(e.target.files?.[0] ?? null)} />
          {sizeOff && (
            <p className="text-xs text-[#F59E0B] font-semibold mt-1">
              This file is {size[0]} × {size[1]}. {ZONES[form.zone].label} is {wantW} × {wantH}, so it will be cropped to fit.
            </p>
          )}
          {tooBig && (
            <p className="text-xs text-[#F59E0B] font-semibold mt-1">
              Over {BIG_FILE_MB} MB. Supabase may refuse it on our plan; export a smaller MP4 if the upload fails.
            </p>
          )}
        </div>
        <div>
          <label className={labelCls}>Title</label>
          <input className={inputCls} required value={form.title} onChange={e => set('title', e.target.value)} />
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={labelCls}>Start</label>
            <input className={inputCls} type="date" value={form.run_start} onChange={e => set('run_start', e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>End</label>
            <input className={inputCls} type="date" value={form.run_end} onChange={e => set('run_end', e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Seconds (optional)</label>
            <input className={inputCls} type="number" min={3} max={120} value={form.seconds}
                   onChange={e => set('seconds', e.target.value)} placeholder="default" />
          </div>
        </div>
        <div>
          <label className={labelCls}>Kiosk</label>
          <select className={inputCls} value={form.kiosk_id} onChange={e => set('kiosk_id', e.target.value)}>
            <option value="">All kiosks</option>
            {kiosks.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.is_house} disabled={Boolean(form.deal_id)}
                 onChange={e => set('is_house', e.target.checked)} />
          House ad (MySyde filler, e.g. "Advertise here"): only plays when no paid ads are running in this spot
        </label>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className={btnGhost} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={saving || !file}>{saving ? 'Uploading…' : 'Upload'}</button>
        </div>
      </form>
    </Modal>
  )
}

function Modal({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-50 bg-[#111827]/40 flex items-center justify-center p-4" onMouseDown={onClose}>
      <div className="bg-white rounded-[14px] w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 shadow-xl"
           onMouseDown={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-extrabold">{title}</h3>
          <button className="text-[#6B7280] hover:text-[#111827] text-xl leading-none" onClick={onClose} aria-label="Close">×</button>
        </div>
        {children}
      </div>
    </div>
  )
}
