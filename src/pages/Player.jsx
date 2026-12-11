import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'

// ─────────────────────────────────────────────────────────────────────────────
// MySyde screen player: what each kiosk side shows full screen (replaces Mandoe).
//
// Layout matches the Creative Specs (2160 × 3840 portrait):
//   top banner     2160 × 768   (20%)  rotates every banner_seconds
//   middle         2160 × 2304  (60%)  our kiosk app; a takeover ad drops in
//                                      every takeover_every_sec when nobody is
//                                      using the screen, and a tap closes it
//   bottom banner  2160 × 768   (20%)  rotates every banner_seconds
//
// URL: /play/<screen key>       → the real screen (checks in, counts plays)
//      /play/<screen key>?preview=1 → look only: no check-in, no play counts
//
// No login. The player can only call screen_playlist / screen_checkin with its
// own key. If the internet drops it keeps playing its last saved playlist.
// ─────────────────────────────────────────────────────────────────────────────

export const PLAYER_VERSION = 'player-1.0'
const CHECKIN_MS        = 60_000
const VIDEO_MAX_MS      = 120_000   // safety net if a video never fires "ended"
const cacheKey = key => `mysyde-screen:${key}`

function hourStamp() {
  const d = new Date()
  d.setMinutes(0, 0, 0)
  return d.toISOString()
}

// ─── One rotating zone (top or bottom banner) ───────────────────────────────

function BannerZone({ ads, defaultSeconds, onShow, label }) {
  const [index, setIndex] = useState(0)
  const ad = ads.length ? ads[index % ads.length] : null
  const advance = useCallback(() => setIndex(i => i + 1), [])

  // Report each time an ad comes on screen.
  useEffect(() => {
    if (ad) onShow(ad)
  }, [ad, index, onShow])

  // Images advance on a timer; videos advance when they end (with a safety net).
  // A lone image still "advances" to itself so each showing is counted.
  useEffect(() => {
    if (!ad) return
    const ms = ad.media_type === 'video'
      ? VIDEO_MAX_MS
      : (ad.seconds ?? defaultSeconds) * 1000
    const t = setTimeout(advance, ms)
    return () => clearTimeout(t)
  }, [ad, index, ads.length, defaultSeconds, advance])

  // Warm the browser cache for the next image so the swap is instant.
  useEffect(() => {
    if (ads.length < 2) return
    const next = ads[(index + 1) % ads.length]
    if (next.media_type === 'image') new Image().src = next.file_url
  }, [ads, index])

  if (!ad) return <div className="w-full h-full bg-[#111827]" aria-label={`${label} (empty)`} />

  return (
    <div className="w-full h-full bg-[#111827] overflow-hidden" aria-label={label}>
      {/* A lone image keeps the same element (no flicker); everything else remounts. */}
      <AdMedia key={ads.length === 1 && ad.media_type === 'image' ? ad.id : `${ad.id}-${index}`}
               ad={ad} onEnded={advance} />
    </div>
  )
}

function AdMedia({ ad, onEnded, loop = false }) {
  if (ad.media_type === 'video') {
    return (
      <video
        src={ad.file_url}
        className="w-full h-full object-cover"
        autoPlay
        muted
        playsInline
        loop={loop}
        onEnded={loop ? undefined : onEnded}
        onError={onEnded}
      />
    )
  }
  return (
    <img
      src={ad.file_url}
      alt=""
      draggable={false}
      className="w-full h-full object-cover select-none"
      onError={onEnded}
    />
  )
}

// ─── The player ──────────────────────────────────────────────────────────────

export default function Player() {
  const { screenKey } = useParams()
  const [params] = useSearchParams()
  const preview = params.get('preview') === '1'

  const [playlist, setPlaylist] = useState(() => {
    try { return JSON.parse(localStorage.getItem(cacheKey(screenKey))) } catch { return null }
  })
  const [status, setStatus] = useState('loading') // loading | ok | offline | unknown
  const [takeover, setTakeover] = useState(null)   // ad currently covering the middle

  const playsRef      = useRef({})            // `${adId}|${hour}` → count since last check-in
  const nowPlayingRef = useRef({})            // zone → ad id
  const lastActiveRef = useRef(0)             // last time someone used the app in the middle
  const takeoverIdx   = useRef(0)
  const takeoverRef   = useRef(null)          // mirrors `takeover` for the check-in
  const lastTakeoverEnd = useRef(0)           // set at start: first takeover waits one full interval
  const reloadFlagRef = useRef(undefined)     // reload_requested_at seen at start
  const playlistJson  = useRef(playlist ? JSON.stringify(playlist) : '')

  // ── Count a play ─────────────────────────────────────────────────────────
  const recordShow = useCallback((zone, ad) => {
    nowPlayingRef.current[zone] = ad.id
    if (preview) return
    const k = `${ad.id}|${hourStamp()}`
    playsRef.current[k] = (playsRef.current[k] ?? 0) + 1
  }, [preview])
  const onTop    = useCallback(ad => recordShow('top', ad), [recordShow])
  const onBottom = useCallback(ad => recordShow('bottom', ad), [recordShow])

  // ── Load the playlist (and keep a copy for when the internet drops) ──────
  const loadPlaylist = useCallback(async () => {
    const { data, error } = await supabase.rpc('screen_playlist', { p_key: screenKey })
    if (error) { setStatus('offline'); return }
    if (!data) { setStatus('unknown'); return }
    // Only swap the playlist when it really changed, so banners and timers
    // aren't restarted (and plays aren't double-counted) every minute.
    const json = JSON.stringify(data)
    if (json !== playlistJson.current) {
      playlistJson.current = json
      setPlaylist(data)
    }
    setStatus('ok')
    try { localStorage.setItem(cacheKey(screenKey), JSON.stringify(data)) } catch { /* storage full: keep playing */ }

    // "Reload screen" button in the CRM: reload once the flag changes.
    const flag = data.screen?.reload_requested_at ?? null
    if (reloadFlagRef.current === undefined) reloadFlagRef.current = flag
    else if (flag !== reloadFlagRef.current && !preview) window.location.reload()
  }, [screenKey, preview])

  // ── Check in: alive + what's on + play counts ────────────────────────────
  const checkIn = useCallback(async () => {
    if (preview) return
    const counts = playsRef.current
    playsRef.current = {}
    const plays = Object.entries(counts).map(([k, n]) => {
      const [ad_id, hour] = k.split('|')
      return { ad_id, hour, plays: n }
    })
    const nowPlaying = { ...nowPlayingRef.current, takeover: takeoverRef.current?.id ?? null }
    const { error } = await supabase.rpc('screen_checkin', {
      p_key: screenKey, p_now_playing: nowPlaying, p_version: PLAYER_VERSION, p_plays: plays,
    })
    if (error) {
      // Put the counts back so they go with the next check-in.
      for (const [k, n] of Object.entries(counts)) playsRef.current[k] = (playsRef.current[k] ?? 0) + n
    }
  }, [screenKey, preview])

  useEffect(() => {
    // Initial load runs once; state updates happen after the network call returns.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadPlaylist()
    const t = setInterval(() => { checkIn(); loadPlaylist() }, CHECKIN_MS)
    return () => clearInterval(t)
  }, [loadPlaylist, checkIn])

  // ── Is someone using the app in the middle? ──────────────────────────────
  // A tap inside the app moves focus into it, which blurs this page. The app can
  // also post {type: 'mysyde:activity'} to us for every touch.
  useEffect(() => {
    const touch = () => { lastActiveRef.current = Date.now() }
    const onMessage = e => { if (e.data?.type === 'mysyde:activity') touch() }
    window.addEventListener('blur', touch)
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('blur', touch)
      window.removeEventListener('message', onMessage)
    }
  }, [])

  const screen       = playlist?.screen
  const { topAds, bottomAds, middleAds } = useMemo(() => {
    const ads = playlist?.ads ?? []
    return {
      topAds:    ads.filter(a => a.zone === 'top'),
      bottomAds: ads.filter(a => a.zone === 'bottom'),
      middleAds: ads.filter(a => a.zone === 'middle'),
    }
  }, [playlist])
  const bannerSecs   = screen?.banner_seconds ?? 7
  const everyMs      = (screen?.takeover_every_sec ?? 60) * 1000
  const takeoverMs   = (screen?.takeover_seconds ?? 10) * 1000
  const hasApp       = Boolean(screen?.app_url)

  // ── Takeover schedule ────────────────────────────────────────────────────
  // With the app in the middle: a takeover once every `everyMs`, and only when
  // nobody has touched the screen for that long. With no app: takeovers rotate
  // back to back. Checked every second so a busy screen catches up later.
  const showTakeover = useCallback(ad => {
    takeoverRef.current = ad
    setTakeover(ad)
  }, [])
  const endTakeover = useCallback(() => {
    takeoverRef.current = null
    lastTakeoverEnd.current = Date.now()
    setTakeover(null)
  }, [])

  useEffect(() => {
    if (!lastTakeoverEnd.current) lastTakeoverEnd.current = Date.now()
  }, [])

  useEffect(() => {
    if (!middleAds.length) return
    const t = setInterval(() => {
      if (takeoverRef.current) return
      const now = Date.now()
      if (hasApp) {
        if (now - lastTakeoverEnd.current < everyMs) return
        if (now - lastActiveRef.current < everyMs) return
      }
      const ad = middleAds[takeoverIdx.current % middleAds.length]
      takeoverIdx.current += 1
      showTakeover(ad)
    }, 1000)
    return () => clearInterval(t)
  }, [middleAds, hasApp, everyMs, showTakeover])

  // Count the takeover and end it after its time (videos end on their own).
  useEffect(() => {
    if (!takeover) return
    recordShow('middle', takeover)
    // Take focus back so the next tap in the app registers as activity again.
    window.focus()
    // With no app, a single takeover image just stays up.
    if (!hasApp && middleAds.length === 1 && takeover.media_type === 'image') return
    const ms = takeover.media_type === 'video'
      ? VIDEO_MAX_MS
      : (takeover.seconds ?? takeoverMs / 1000) * 1000
    const t = setTimeout(endTakeover, ms)
    return () => clearTimeout(t)
  }, [takeover, takeoverMs, hasApp, middleAds.length, recordShow, endTakeover])

  // If the playlist changes and the takeover on screen was removed, end it.
  useEffect(() => {
    if (!takeover || middleAds.some(a => a.id === takeover.id)) return
    const t = setTimeout(endTakeover, 0)
    return () => clearTimeout(t)
  }, [middleAds, takeover, endTakeover])

  // ── Screens before the first playlist arrives ────────────────────────────
  if (!playlist) {
    return (
      <div className="fixed inset-0 bg-[#111827] flex items-center justify-center text-white/60 text-2xl font-semibold">
        {status === 'unknown' ? 'This screen link is not set up in MySyde Connect.' :
         status === 'offline' ? 'Connecting…' : 'MySyde'}
      </div>
    )
  }

  return (
    <div className="fixed inset-0 bg-[#111827] grid overflow-hidden"
         style={{ gridTemplateRows: '20% 60% 20%', cursor: preview ? 'auto' : 'none' }}>
      <BannerZone ads={topAds} defaultSeconds={bannerSecs} onShow={onTop} label="Top banner" />

      <div className="relative w-full h-full overflow-hidden bg-[#111827]">
        {hasApp && (
          <iframe
            src={screen.app_url}
            title="MySyde kiosk app"
            className="absolute inset-0 w-full h-full border-0"
            allow="geolocation; clipboard-write"
          />
        )}
        {takeover && (
          <button
            type="button"
            className="absolute inset-0 w-full h-full p-0 border-0 bg-[#111827]"
            onClick={() => { lastActiveRef.current = Date.now(); endTakeover() }}
            aria-label="Close ad"
          >
            <AdMedia key={takeover.id} ad={takeover} onEnded={endTakeover}
                     loop={!hasApp && middleAds.length === 1} />
          </button>
        )}
      </div>

      <BannerZone ads={bottomAds} defaultSeconds={bannerSecs} onShow={onBottom} label="Bottom banner" />

      {preview && (
        <div className="fixed top-3 left-3 rounded-full bg-[#F59E0B] text-[#111827] text-xs font-bold px-3 py-1 shadow">
          Preview · {screen?.name} · plays not counted
        </div>
      )}
      {status === 'offline' && (
        // Tiny marker only staff would notice: playing the saved playlist.
        <div className="fixed bottom-2 right-2 w-2 h-2 rounded-full bg-[#F59E0B]/70" />
      )}
    </div>
  )
}
