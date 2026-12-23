import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fitStyle } from '../lib/screenFit'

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
//
// Idle detection: the kiosk app runs in a cross-origin iframe, so we can't see
// its taps directly. The app should post {type: 'mysyde:activity'} to its
// parent on every pointerdown/keydown. Until it does, we fall back to the page
// losing focus when someone taps into the app (fires once per focus change).
// ─────────────────────────────────────────────────────────────────────────────

export const PLAYER_VERSION = 'player-1.3'
const CHECKIN_MS        = 60_000
const VIDEO_MAX_MS      = 120_000   // safety net if a video never fires "ended"
const FAILED_RETRY_MS   = 5_000     // a file that won't load is skipped after this
const CRASH_RELOAD_MS   = 30_000
const cacheKey   = key => `mysyde-screen:${key}`
const pendingKey = key => `mysyde-screen-plays:${key}`

function hourStamp() {
  const d = new Date()
  d.setMinutes(0, 0, 0)
  return d.toISOString()
}

function readJson(k) {
  try { return JSON.parse(localStorage.getItem(k)) } catch { return null }
}
function writeJson(k, v) {
  try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* storage full: keep playing */ }
}

// ─── One rotating zone (top or bottom banner) ───────────────────────────────

function BannerZone({ ads, defaultSeconds, onShow, label }) {
  const [index, setIndex] = useState(0)
  const [readyKey, setReadyKey]   = useState(null)   // media element that has loaded
  const [failedKey, setFailedKey] = useState(null)   // media element that failed
  const ad = ads.length ? ads[index % ads.length] : null
  const lone = ads.length === 1 && ad?.media_type === 'image'
  // A lone image keeps the same element (no flicker); everything else remounts.
  // A lone image that failed gets a fresh element on each retry so the browser
  // tries the file again (otherwise it stays blank after an outage).
  const loneFailed = lone && failedKey && failedKey.startsWith(ad.id)
  const mediaKey = ad ? (lone && !loneFailed ? ad.id : `${ad.id}-${index}`) : null
  const advance = useCallback(() => setIndex(i => i + 1), [])

  // Count a play only once the ad is really on screen. Keyed on ids, not on
  // the ad object, so a playlist refresh doesn't count the same showing twice.
  useEffect(() => {
    if (ad && readyKey === mediaKey) onShow(ad)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, readyKey, mediaKey, onShow])

  // Images advance on a timer; videos advance when they end (with a safety net).
  // A file that fails to load is skipped after a short pause, never in a tight loop.
  useEffect(() => {
    if (!ad) return
    const ms = failedKey === mediaKey ? FAILED_RETRY_MS
      : ad.media_type === 'video' ? VIDEO_MAX_MS
      : (ad.seconds ?? defaultSeconds) * 1000
    const t = setTimeout(advance, ms)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaKey, index, failedKey, ad?.media_type, ad?.seconds, defaultSeconds, advance])

  // Warm the browser cache for the next image so the swap is instant.
  useEffect(() => {
    if (ads.length < 2) return
    const next = ads[(index + 1) % ads.length]
    if (next.media_type === 'image') new Image().src = next.file_url
  }, [ads, index])

  if (!ad) return <div className="w-full h-full bg-[#111827]" aria-label={`${label} (empty)`} />

  return (
    <div className="w-full h-full bg-[#111827] overflow-hidden" aria-label={label}>
      <AdMedia key={mediaKey} ad={ad}
               onReady={() => { setReadyKey(mediaKey); if (loneFailed) setFailedKey(null) }}
               onEnded={advance}
               onFailed={() => setFailedKey(mediaKey)} />
    </div>
  )
}

function AdMedia({ ad, onReady, onEnded, onFailed, loop = false }) {
  if (ad.media_type === 'video') {
    return (
      <video
        src={ad.file_url}
        className="w-full h-full object-cover"
        autoPlay
        muted
        playsInline
        loop={loop}
        onPlaying={onReady}
        onEnded={loop ? undefined : onEnded}
        onError={onFailed}
      />
    )
  }
  return (
    <img
      src={ad.file_url}
      alt=""
      draggable={false}
      className="w-full h-full object-cover select-none"
      onLoad={onReady}
      onError={onFailed}
    />
  )
}

// ─── Touch lockdown: nothing on the screen leads out of the player ──────────
// Windows kiosk mode runs Edge full screen, but Edge still has its own touch
// gestures. Found on the sandbox kiosk (Dec 16, 2026):
//   - a swipe in from the left edge = Edge "back", which left the player for
//     Edge's start page (Bing search, the open web);
//   - press-and-hold selected text and opened Edge's Copy / Search menu.
// The kiosk app inside the iframe blocks the same things on its own page.
function useKioskLockdown() {
  useEffect(() => {
    const html = document.documentElement
    const body = document.body
    const saved = [html, body].map(el => el.getAttribute('style'))
    for (const el of [html, body]) {
      el.style.overscrollBehavior = 'none'   // no swipe-to-go-back, no pull-to-refresh
      el.style.userSelect = 'none'
      el.style.webkitUserSelect = 'none'
      el.style.webkitTouchCallout = 'none'
    }
    const block = e => e.preventDefault()
    document.addEventListener('contextmenu', block)
    document.addEventListener('selectstart', block)
    document.addEventListener('dragstart', block)

    // Back stop (second line of defence after overscroll-behavior): keep one
    // extra player entry on top of the history, so a "back" lands on the
    // player again instead of Edge's start page. Edge treats an entry added
    // before anyone touched the page as skippable until the first touch (a
    // touch inside the kiosk app counts too), so after boot the swipe block
    // above carries it alone. Touches and app activity put the entry back if
    // a "back" used it up. One entry only: reloads and touches never pile up
    // history (here() does nothing while the entry is on top).
    const here = () => {
      if (history.state?.mysydePlayer) return
      history.pushState({ mysydePlayer: true }, '', window.location.href)
    }
    const onMessage = e => { if (e.data?.type === 'mysyde:activity') here() }
    here()
    window.addEventListener('popstate', here)
    window.addEventListener('pointerdown', here, true)
    window.addEventListener('message', onMessage)

    return () => {
      [html, body].forEach((el, i) => {
        if (saved[i] === null) el.removeAttribute('style'); else el.setAttribute('style', saved[i])
      })
      document.removeEventListener('contextmenu', block)
      document.removeEventListener('selectstart', block)
      document.removeEventListener('dragstart', block)
      window.removeEventListener('popstate', here)
      window.removeEventListener('pointerdown', here, true)
      window.removeEventListener('message', onMessage)
    }
  }, [])
}

// The kiosk app is built for the panel at 100% Windows scaling (2160 × 2304
// CSS px in the middle). A new Windows account can pick a bigger "recommended"
// scaling, which squeezes the app and cuts off its bottom. Undo whatever
// scaling Windows uses so the app always gets the real screen pixels.
function useDevicePixelRatio() {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1)
  useEffect(() => {
    const mq = window.matchMedia(`(resolution: ${dpr}dppx)`)
    const onChange = () => setDpr(window.devicePixelRatio || 1)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [dpr])
  return dpr
}

// ─── Crash safety: a render error shows the dark screen, then reloads ───────

class PlayerErrorBoundary extends Component {
  constructor(props) { super(props); this.state = { failed: false } }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { setTimeout(() => window.location.reload(), CRASH_RELOAD_MS) }
  render() {
    return this.state.failed ? <div className="fixed inset-0 bg-[#111827]" /> : this.props.children
  }
}

export default function Player() {
  useKioskLockdown()
  return (
    <PlayerErrorBoundary>
      <PlayerScreen />
    </PlayerErrorBoundary>
  )
}

// ─── The player ──────────────────────────────────────────────────────────────

function PlayerScreen() {
  const { screenKey } = useParams()
  const [params] = useSearchParams()
  const preview = params.get('preview') === '1'
  // Undo Windows scaling on the kiosk itself. A staff preview on a laptop
  // (landscape, often a 2x Retina screen or browser zoom) keeps the old look.
  const screenDpr = useDevicePixelRatio()
  const dpr = !preview || window.innerHeight > window.innerWidth ? screenDpr : 1

  const [playlist, setPlaylist] = useState(() => readJson(cacheKey(screenKey)))
  const [status, setStatus] = useState('loading') // loading | ok | offline | unknown
  const [takeover, setTakeover] = useState(null)   // ad currently covering the middle
  const [frameKey, setFrameKey] = useState(0)      // bump to reload the kiosk app

  // Play counts not yet sent; kept in localStorage so a reload or restart
  // while offline doesn't lose them.
  const [savedPlays] = useState(() => (preview ? {} : (readJson(pendingKey(screenKey)) ?? {})))
  const playsRef      = useRef(savedPlays)
  const nowPlayingRef = useRef({})            // zone → ad id
  const lastActiveRef = useRef(0)             // last time someone used the screen
  const takeoverIdx   = useRef(0)
  const takeoverRef   = useRef(null)          // mirrors `takeover` for the check-in
  const lastTakeoverEnd = useRef(0)           // set at start: first takeover waits one full interval
  // "Reload screen" baseline: start from the saved playlist so a reload asked
  // for while this screen was offline still happens once it reconnects.
  const reloadFlagRef = useRef(playlist ? (playlist.screen?.reload_requested_at ?? null) : undefined)
  const playlistJson  = useRef(playlist ? JSON.stringify(playlist) : '')
  const statusRef     = useRef('loading')
  const iframeRef     = useRef(null)
  const closeBtnRef   = useRef(null)

  // ── Count a play ─────────────────────────────────────────────────────────
  const recordShow = useCallback((zone, ad) => {
    nowPlayingRef.current[zone] = ad.id
    if (preview) return
    const k = `${ad.id}|${hourStamp()}`
    playsRef.current[k] = (playsRef.current[k] ?? 0) + 1
    writeJson(pendingKey(screenKey), playsRef.current)
  }, [preview, screenKey])
  const onTop    = useCallback(ad => recordShow('top', ad), [recordShow])
  const onBottom = useCallback(ad => recordShow('bottom', ad), [recordShow])

  // ── Load the playlist (and keep a copy for when the internet drops) ──────
  const loadPlaylist = useCallback(async () => {
    const { data, error } = await supabase.rpc('screen_playlist', { p_key: screenKey })
    if (error) { statusRef.current = 'offline'; setStatus('offline'); return }
    if (!data) {
      // This screen was removed in the CRM: stop playing the saved copy.
      try { localStorage.removeItem(cacheKey(screenKey)) } catch { /* ignore */ }
      playlistJson.current = ''
      setPlaylist(null)
      statusRef.current = 'unknown'
      setStatus('unknown')
      return
    }
    // Back online after an outage: reload the kiosk app in case it showed an error page.
    if (statusRef.current === 'offline') setFrameKey(k => k + 1)
    statusRef.current = 'ok'
    // Only swap the playlist when it really changed, so banners and timers
    // aren't restarted every minute.
    const json = JSON.stringify(data)
    if (json !== playlistJson.current) {
      playlistJson.current = json
      setPlaylist(data)
    }
    setStatus('ok')
    writeJson(cacheKey(screenKey), data)

    // "Reload screen" button in the CRM: reload once the flag changes.
    const flag = data.screen?.reload_requested_at ?? null
    if (reloadFlagRef.current === undefined) reloadFlagRef.current = flag
    else if (flag !== reloadFlagRef.current && !preview) {
      // Remember this request outside the cache too, so a failed cache write
      // can never turn one Reload press into an endless reload loop.
      let handled = null
      try { handled = sessionStorage.getItem(`mysyde-screen-reload:${screenKey}`) } catch { /* ignore */ }
      reloadFlagRef.current = flag
      if (handled !== flag) {
        try { sessionStorage.setItem(`mysyde-screen-reload:${screenKey}`, flag ?? '') } catch { /* ignore */ }
        window.location.reload()
      }
    }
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
    writeJson(pendingKey(screenKey), playsRef.current)
  }, [screenKey, preview])

  useEffect(() => {
    // Load and check in straight away (so a reload shows Online at once), then every minute.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadPlaylist()
    checkIn()
    const t = setInterval(() => { checkIn(); loadPlaylist() }, CHECKIN_MS)
    return () => clearInterval(t)
  }, [loadPlaylist, checkIn])

  // ── Is someone using the screen? ─────────────────────────────────────────
  // Any touch on this page (banners, takeover), the page losing focus to the
  // app, or an activity message from the app itself.
  useEffect(() => {
    const touch = () => { lastActiveRef.current = Date.now() }
    const onMessage = e => {
      if (e.source && e.source === iframeRef.current?.contentWindow && e.data?.type === 'mysyde:activity') touch()
    }
    window.addEventListener('blur', touch)
    window.addEventListener('pointerdown', touch)
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('blur', touch)
      window.removeEventListener('pointerdown', touch)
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
  const takeoverCounted = useRef(false)       // one play per showing, even if a video buffers
  const showTakeover = useCallback(ad => {
    takeoverRef.current = ad
    takeoverCounted.current = false
    setTakeover(ad)
  }, [])
  const countTakeover = useCallback(() => {
    if (takeoverCounted.current || !takeoverRef.current) return
    takeoverCounted.current = true
    recordShow('middle', takeoverRef.current)
  }, [recordShow])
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

  // While a takeover is up: pull focus out of the app (so the next tap into
  // the app registers as activity), and end it after its time (videos end on
  // their own). Keyed on the takeover's id so a playlist refresh doesn't restart it.
  const takeoverId   = takeover?.id ?? null
  const takeoverType = takeover?.media_type
  const takeoverSecs = takeover?.seconds
  useEffect(() => {
    if (!takeoverId) return
    closeBtnRef.current?.focus({ preventScroll: true })
    // With no app, a single takeover image just stays up.
    if (!hasApp && middleAds.length === 1 && takeoverType === 'image') return
    const ms = takeoverType === 'video'
      ? VIDEO_MAX_MS
      : (takeoverSecs ?? takeoverMs / 1000) * 1000
    const t = setTimeout(endTakeover, ms)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [takeoverId, endTakeover])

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

  // Outer = the whole screen; inner = the picture, pulled in when this screen
  // has margins set (Screens → Settings).
  return (
    <div className="fixed inset-0 bg-[#111827] overflow-hidden" style={{ cursor: preview ? 'auto' : 'none' }}>
    <div className="w-full h-full grid overflow-hidden"
         style={{ gridTemplateRows: '20% 60% 20%', ...fitStyle(screen?.fit) }}>
      <BannerZone ads={topAds} defaultSeconds={bannerSecs} onShow={onTop} label="Top banner" />

      <div className="relative w-full h-full overflow-hidden bg-[#111827]">
        {hasApp && (
          <iframe
            key={frameKey}
            ref={iframeRef}
            src={screen.app_url}
            title="MySyde kiosk app"
            className="absolute top-0 left-0 border-0"
            // Drawn at the screen's real pixel size, then shrunk back to fit,
            // so Windows scaling never changes the app's layout.
            style={{
              // +1 screen px so rounding at 125% / 150% never leaves a dark sliver.
              width: dpr === 1 ? '100%' : `calc(${dpr * 100}% + ${dpr}px)`,
              height: dpr === 1 ? '100%' : `calc(${dpr * 100}% + ${dpr}px)`,
              transform: dpr === 1 ? undefined : `scale(${1 / dpr})`,
              transformOrigin: '0 0',
            }}
            // No top-navigation or pop-ups: the app can never take the screen off the player.
            sandbox="allow-scripts allow-same-origin allow-forms"
            allow="geolocation; clipboard-write"
          />
        )}
        {takeover && (
          <button
            ref={closeBtnRef}
            type="button"
            className="absolute inset-0 w-full h-full p-0 border-0 bg-[#111827] outline-none"
            onClick={() => { lastActiveRef.current = Date.now(); endTakeover() }}
            aria-label="Close ad"
          >
            <AdMedia key={takeover.id} ad={takeover}
                     onReady={countTakeover}
                     onEnded={endTakeover}
                     onFailed={endTakeover}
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
    </div>
  )
}
