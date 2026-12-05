import React, { createContext, useContext, useState, useEffect, useRef } from 'react'
import { api, getSession, setSession, clearSession } from './lib/api'
import { BrowserRouter, Routes, Route, useNavigate, Navigate, useLocation } from 'react-router-dom'
import Sidebar from './components/Sidebar'
import Dashboard from './pages/Dashboard'
import CommunityView from './pages/CommunityView'
import AdminDashboard from './pages/AdminDashboard'
import JoinPage from './pages/JoinPage'
import LoginPage from './pages/LoginPage'
import WelcomeLanding from './pages/WelcomeLanding'
import MessagesPage from './pages/MessagesPage'
import AnalyticsPage from './pages/AnalyticsPage'
import { CREAFI_COURSE } from './data/creafiCourse'
import { CREAFI_LITE } from './data/creafiLiteCourse'
import { CREAFI_MASTERMIND } from './data/creafiMastermind'
import { CREAFI_GROUP } from './data/creafiGroup'

// ─── Schema v8 — clears stale localStorage ────────────────────────────────────
const SCHEMA_VERSION = 'v10-server'
if (typeof window !== 'undefined' && localStorage.getItem('hub_schema') !== SCHEMA_VERSION) {
  ;['hub_communities','hub_members','hub_events','hub_posts',
    'hub_plans','hub_modules','hub_lessons','hub_enrollments',
    'hub_educators','hub_educator_plan','hub_brevo',
    'hub_users','hub_session','hub_messages','hub_notifications','hub_sequences',
  ].forEach(k => localStorage.removeItem(k))
  localStorage.setItem('hub_schema', SCHEMA_VERSION)
}

// ─── Slug / domain helpers ────────────────────────────────────────────────────
export function generateSlug(name) {
  return name.toLowerCase().replace(/'/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')
}
export function getBaseDomain() {
  if (typeof window === 'undefined') return 'mpact.net'
  const h = window.location.hostname
  if (h === 'localhost' || h === '127.0.0.1') return window.location.host
  const parts = h.split('.')
  return parts.length >= 2 ? parts.slice(-2).join('.') : h
}
export function getCommunityUrl(community, isPro) {
  const base = getBaseDomain()
  if (isPro && community.slug) return `https://${community.slug}.${base}`
  return `https://${base}/join/${community.id}`
}

// ─── Initial Data ─────────────────────────────────────────────────────────────

const INITIAL_COMMUNITIES = [
  {
    id: 'creafi', slug: 'creafi',
    name: "Crea'fi",
    description: "Create finance. Create freedom. Real deals, real integrity, real wealth.",
    color: '#18181b', emoji: '💡', memberCount: 0, joinUrl: 'https://creafigenius.com', logoUrl: '/creafi-logo.png',
    category: 'Finance & Wealth', isLocked: false, lockedScreenLogo: null, createdAt: '2026-03-26',
  },
  CREAFI_LITE.community,
  CREAFI_MASTERMIND.community,
  CREAFI_GROUP.community,
]

const INITIAL_USERS = [] // accounts live on the server now (hub_users)

const INITIAL_EDUCATORS = [
  { id: 'edu_chad', name: 'Chad Glover', email: 'chad@creafi.com', communityId: 'creafi',
    plan: 'mpact', status: 'active', nextBillingDate: '2026-04-26', joinedAt: '2026-03-26' },
]

const INITIAL_PLANS = [
  { id: 'pl_creafi_annual', communityId: 'creafi', name: "Crea'fi", price: 497, interval: 'year',
    description: 'Full membership, billed once a year',
    features: ['Private members community','Live sessions every week: Deal Lab, Sales Practice, Office Hours','Replays by topic and property type','Creative finance, wholesale, agent outreach, and sales tracks','Contracts and agreements','Work reviews on your real deals','Crea\'fi shirt mailed to you'], isActive: true },
  // Lite is no longer SOLD (storefront shows only $497 / $1,500 / $3,500). It is seeded INACTIVE so
  // it never appears on the storefront, but the creafi-lite community + content stay live for
  // grandfathered members, whose access comes from their ACTIVE enrollment, not this plan row.
  { ...CREAFI_LITE.plan, isActive: false },
  ...CREAFI_MASTERMIND.plans,
  ...CREAFI_GROUP.plans,
]

const INITIAL_SEQUENCES = [
  { id: 'seq_welcome', name: 'Welcome Series', trigger: 'join', delayDays: 0,
    subject: 'Welcome to {{community}}!', body: 'Hi {{name}},\n\nWelcome to {{community}}! We\'re thrilled to have you. Here\'s what you can do first:\n\n1. Introduce yourself in the Community Feed\n2. Check out the course content\n3. Join our next live session\n\nLet\'s build something great together!\n\n— The Team', isActive: true },
  { id: 'seq_day3', name: 'Day 3 Check-in', trigger: 'join', delayDays: 3,
    subject: 'How\'s it going, {{name}}?', body: 'Hi {{name}},\n\nYou\'ve been a member of {{community}} for 3 days now. Have you had a chance to explore everything?\n\nDon\'t forget to:\n• Post your introduction\n• Attend the next live session\n• Start the first lesson\n\nWe\'re here if you need anything!\n\n— The Team', isActive: true },
  { id: 'seq_day7', name: 'Week 1 Win', trigger: 'join', delayDays: 7,
    subject: 'One week in — what\'s your win?', body: 'Hi {{name}},\n\nOne full week! Congrats on sticking with it.\n\nShare your Week 1 win in the Community Feed — big or small, it matters.\n\nKeep going!\n\n— The Team', isActive: false },
]

const INITIAL_MEMBERS     = []
const INITIAL_EVENTS      = []
const INITIAL_POSTS       = []
const INITIAL_MODULES     = []
const INITIAL_LESSONS     = []
const INITIAL_ENROLLMENTS = []
const INITIAL_MESSAGES    = []
const INITIAL_NOTIFICATIONS = []
const INITIAL_BREVO       = { apiKey: '', senderName: 'Mpact', senderEmail: '' }

// ─── Context ──────────────────────────────────────────────────────────────────
export const AppContext = createContext()
export function useApp() { return useContext(AppContext) }

const AVATAR_COLORS = ['#6366f1','#10b981','#f59e0b','#ef4444','#8b5cf6','#06b6d4','#ec4899','#f97316','#14b8a6','#84cc16']

function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback } catch { return fallback }
}
function save(key, data) {
  try { localStorage.setItem(key, JSON.stringify(data)) } catch {}
}

function AppProvider({ children }) {
  const [communities,    setCommunities]    = useState(() => load('hub_communities',    INITIAL_COMMUNITIES))
  const [members,        setMembers]        = useState(() => load('hub_members',        INITIAL_MEMBERS))
  const [events,         setEvents]         = useState(() => load('hub_events',         INITIAL_EVENTS))
  const [posts,          setPosts]          = useState(() => load('hub_posts',          INITIAL_POSTS))
  const [plans,          setPlans]          = useState(() => load('hub_plans',          INITIAL_PLANS))
  const [modules,        setModules]        = useState(() => load('hub_modules',        INITIAL_MODULES))
  const [lessons,        setLessons]        = useState(() => load('hub_lessons',        INITIAL_LESSONS))
  const [enrollments,    setEnrollments]    = useState(() => load('hub_enrollments',    INITIAL_ENROLLMENTS))
  const [educators,      setEducators]      = useState(() => load('hub_educators',      INITIAL_EDUCATORS))
  const [brevoSettings,  setBrevoSettings]  = useState(() => load('hub_brevo',          INITIAL_BREVO))
  const [educatorPlan,   setEducatorPlan]   = useState(() => load('hub_educator_plan',  { tier: 'mpact' }))
  const [users]                               = useState(INITIAL_USERS)
  const [messages,       setMessages]       = useState(() => load('hub_messages',       INITIAL_MESSAGES))
  const [notifications,  setNotifications]  = useState(() => load('hub_notifications',  INITIAL_NOTIFICATIONS))
  const [sequences,      setSequences]      = useState(() => load('hub_sequences',      INITIAL_SEQUENCES))
  const [courses,        setCourses]        = useState(() => load('hub_courses',        []))
  const [replays,        setReplays]        = useState(() => load('hub_replays',        []))
  const [progress,       setProgress]       = useState(() => load('hub_progress',       []))
  const [merch,          setMerch]          = useState(() => load('hub_merch',          []))
  const [contracts,      setContracts]      = useState(() => load('hub_contracts',      []))
  const [currentUser,    setCurrentUser]    = useState(() => getSession()?.user || null)
  const [hydrated,       setHydrated]       = useState(false)
  const lastServer = useRef({})   // key -> JSON of last value seen from/sent to the server
  const timers     = useRef({})

  const setters = { communities: setCommunities, members: setMembers, events: setEvents, posts: setPosts, plans: setPlans,
    modules: setModules, lessons: setLessons, enrollments: setEnrollments, educators: setEducators, educatorPlan: setEducatorPlan,
    messages: setMessages, notifications: setNotifications, sequences: setSequences, courses: setCourses, replays: setReplays, progress: setProgress, merch: setMerch, contracts: setContracts }

  // ── Server hydration: everything shared lives on the server (Railway MySQL); localStorage is only a cache ──
  const pull = async () => {
    if (!getSession()?.token) return
    try {
      const data = await api.getState()
      for (const [k, v] of Object.entries(data)) {
        if (v == null || !setters[k]) continue
        lastServer.current[k] = JSON.stringify(v)
        setters[k](v)
      }
    } catch (e) { if (e.status === 401) { clearSession(); setCurrentUser(null) } }
  }
  useEffect(() => {
    let alive = true
    ;(async () => {
      if (getSession()?.token) {
        try { const { user } = await api.me(); if (alive) { setCurrentUser(user); setSession({ ...getSession(), user }) } }
        catch (e) { if (e.status === 401) { clearSession(); if (alive) setCurrentUser(null) } }
        await pull()
      }
      if (alive) setHydrated(true)
    })()
    const onFocus = () => pull()
    window.addEventListener('focus', onFocus)
    const iv = setInterval(pull, 60000)
    return () => { alive = false; window.removeEventListener('focus', onFocus); clearInterval(iv) }
  }, [currentUser?.id]) // eslint-disable-line

  const sync = (key, data) => {
    save(`hub_${key === 'educatorPlan' ? 'educator_plan' : key}`, data)
    if (!hydrated || !getSession()?.token) return
    const json = JSON.stringify(data)
    if (lastServer.current[key] === json) return
    clearTimeout(timers.current[key])
    timers.current[key] = setTimeout(async () => {
      try { await api.putState(key, data); lastServer.current[key] = json }
      catch (e) { if (e.status !== 403) console.warn('sync failed', key, e.message) }
    }, 400)
  }

  useEffect(() => sync('communities', communities), [communities])
  useEffect(() => sync('members', members), [members])
  useEffect(() => sync('events', events), [events])
  useEffect(() => sync('posts', posts), [posts])
  useEffect(() => sync('plans', plans), [plans])
  useEffect(() => sync('modules', modules), [modules])
  useEffect(() => sync('lessons', lessons), [lessons])
  useEffect(() => sync('enrollments', enrollments), [enrollments])
  useEffect(() => sync('educators', educators), [educators])
  useEffect(() => save('hub_brevo',         brevoSettings), [brevoSettings])
  useEffect(() => sync('educatorPlan', educatorPlan), [educatorPlan])
  useEffect(() => sync('messages', messages), [messages])
  useEffect(() => sync('notifications', notifications), [notifications])
  useEffect(() => sync('sequences', sequences), [sequences])
  useEffect(() => sync('courses', courses), [courses])
  useEffect(() => sync('merch', merch), [merch])
  useEffect(() => sync('contracts', contracts), [contracts])
  useEffect(() => sync('replays', replays), [replays])
  useEffect(() => sync('progress', progress), [progress])

  // ── Seed Crea'fi starter lessons into the EXISTING module shells (admin only) ──
  // The course already has empty modules (Mindset, Creative Finance & Acquisitions,
  // Wholesaling, High-Level Sales Training). We match our content to those modules by
  // title and fill them with lessons, so the admin keeps one course and can rearrange
  // freely. Idempotent, and self-cleans any earlier duplicate modules/course we made.
  useEffect(() => {
    if (!hydrated || !currentUser) return
    if (!['platform_admin', 'admin', 'owner'].includes(currentUser.role)) return
    const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '')
    // NOTE: mod-creafi-1/2/3/7 are the CANONICAL ids for Mindset / Creative Finance /
    // Wholesaling / High-Level Sales in CREAFI_COURSE — they must NOT be treated as dups.
    // Listing them here previously made the seed delete those modules on every admin load,
    // orphaning 59 lessons. Keep this empty unless genuinely duplicate ids reappear.
    const OLD_DUP = []  // retired bad-seed module ids to purge (none currently)
    const creafiMods = modules.filter(m => m.communityId === 'creafi')
    const existingByName = {}
    for (const m of creafiMods) {
      if (OLD_DUP.includes(m.id)) continue
      const k = norm(m.title)
      if (!(k in existingByName)) existingByName[k] = m
    }
    const liveCourseId = (creafiMods.find(m => m.courseId) || {}).courseId || null
    // Each seed module either fills a matching existing shell or is created as a new module.
    const targetBySeedId = {}   // seedId -> { id, courseId }
    const toCreate = []
    for (const sm of CREAFI_COURSE.modules) {
      const ex = existingByName[norm(sm.title)]
      if (ex) targetBySeedId[sm.id] = { id: ex.id, courseId: ex.courseId }
      else { targetBySeedId[sm.id] = { id: sm.id, courseId: liveCourseId }; toCreate.push({ ...sm, courseId: liveCourseId || sm.courseId }) }
    }
    const desired = CREAFI_COURSE.lessons
      .filter(l => targetBySeedId[l.moduleId])
      .map(l => { const t = targetBySeedId[l.moduleId]; return { ...l, moduleId: t.id, courseId: t.courseId || l.courseId } })
    // Additive + self-healing, but never overwrite an existing lesson the admin may have edited:
    const SEED_RE = /^(les-m\d+z?-|cf-)/                                    // only our own seeded lesson ids
    const desiredIds = new Set(desired.map(d => d.id))
    const haveIds = new Set(lessons.map(l => l.id))
    const missing = desired.filter(d => !haveIds.has(d.id))                 // new content to add
    const strayIds = new Set(lessons.filter(l => OLD_DUP.includes(l.moduleId)).map(l => l.id)) // left over from an earlier bad seed
    const staleIds = new Set(lessons.filter(l => SEED_RE.test(l.id) && !desiredIds.has(l.id)).map(l => l.id)) // retired seed lessons we replaced
    const haveMod = new Set(modules.map(m => m.id))
    const newMods = toCreate.filter(m => !haveMod.has(m.id))
    const dupModules = modules.some(m => OLD_DUP.includes(m.id))
    if (missing.length === 0 && strayIds.size === 0 && staleIds.size === 0 && newMods.length === 0 && !dupModules) return  // nothing to do
    const now = Date.now()
    setLessons(ls => {
      const rehomed = ls.filter(l => !staleIds.has(l.id)).map(l => {
        if (!strayIds.has(l.id)) return l
        const d = desired.find(x => x.id === l.id)
        return d ? { ...l, moduleId: d.moduleId, courseId: d.courseId } : l
      })
      const now2 = new Set(rehomed.map(l => l.id))
      return [...rehomed, ...missing.filter(m => !now2.has(m.id)).map(d => ({ ...d, createdAt: now }))]
    })
    if (newMods.length || dupModules) setModules(ms => {
      const cleaned = dupModules ? ms.filter(m => !OLD_DUP.includes(m.id)) : ms
      const have = new Set(cleaned.map(m => m.id))
      return [...cleaned, ...newMods.filter(m => !have.has(m.id)).map(m => ({ ...m, createdAt: now }))]
    })
  }, [hydrated, currentUser?.id, modules, lessons, courses])

  // ── Seed the standalone "Crea'fi Genius Lite" community ($27/mo entry track) ──
  // A separate community/course (communityId 'creafi-lite'), isolated from the main
  // Crea'fi seed/self-heal (which are all scoped to communityId === 'creafi').
  // INITIAL_* only seed a fresh install; live installs already have hub_state, so this
  // additive, admin-only effect inserts the community, plan, course, module, and lessons
  // if they are missing. Idempotent and self-terminating — never overwrites edits.
  useEffect(() => {
    if (!hydrated || !currentUser) return
    if (!['platform_admin', 'admin', 'owner'].includes(currentUser.role)) return
    const liteCourses = CREAFI_LITE.courses || (CREAFI_LITE.course ? [CREAFI_LITE.course] : [])
    const needCommunity = !communities.some(c => c.id === CREAFI_LITE.community.id)
    const needPlan = !plans.some(p => p.id === CREAFI_LITE.plan.id)
    const haveCourse = new Set(courses.map(c => c.id))
    const missingCourses = liteCourses.filter(c => !haveCourse.has(c.id))
    const haveMod = new Set(modules.map(m => m.id))
    const missingMods = CREAFI_LITE.modules.filter(m => !haveMod.has(m.id))
    const haveLes = new Set(lessons.map(l => l.id))
    const missingLes = CREAFI_LITE.lessons.filter(l => !haveLes.has(l.id))
    const liteEvents = CREAFI_LITE.events || []
    const haveEv = new Set(events.map(e => e.id))
    const missingEv = liteEvents.filter(e => !haveEv.has(e.id))
    if (!needCommunity && !needPlan && !missingCourses.length && !missingMods.length && !missingLes.length && !missingEv.length) return
    const now = Date.now()
    if (needCommunity) setCommunities(cs => cs.some(c => c.id === CREAFI_LITE.community.id) ? cs : [...cs, CREAFI_LITE.community])
    // Re-add Lite INACTIVE: the community/content stays for grandfathered members, but it is no
    // longer for sale (storefront hides inactive plans).
    if (needPlan) setPlans(ps => ps.some(p => p.id === CREAFI_LITE.plan.id) ? ps : [...ps, { ...CREAFI_LITE.plan, isActive: false }])
    if (missingCourses.length) setCourses(cs => { const have = new Set(cs.map(c => c.id)); return [...cs, ...missingCourses.filter(c => !have.has(c.id)).map(c => ({ ...c, createdAt: new Date().toISOString() }))] })
    if (missingMods.length) setModules(ms => { const have = new Set(ms.map(m => m.id)); return [...ms, ...missingMods.filter(m => !have.has(m.id)).map(m => ({ ...m, createdAt: now }))] })
    if (missingLes.length) setLessons(ls => { const have = new Set(ls.map(l => l.id)); return [...ls, ...missingLes.filter(l => !have.has(l.id)).map(l => ({ ...l, createdAt: now }))] })
    if (missingEv.length) setEvents(es => { const have = new Set(es.map(e => e.id)); return [...es, ...missingEv.filter(e => !have.has(e.id)).map(e => ({ ...e, createdAt: now }))] })
  }, [hydrated, currentUser?.id, communities, plans, courses, modules, lessons, events])

  // (Removed) The standalone "creafi-genius" duplicate community seed — it cloned the Lite
  // tracks under communityId 'creafi-genius', creating a confusing duplicate "Crea'fi Genius"
  // space with no members. Retired 2026-12-01; the community + its data are deleted from hub_state.

  // Crea'fi Genius Mastermind seed/self-heal — a tier only (no courses/modules/lessons).
  // Additive, admin-only, idempotent: inserts the community and its two plans (Pay in Full,
  // 5-Month Plan) if missing. Never overwrites edits, so updated Stripe price IDs persist.
  useEffect(() => {
    if (!hydrated || !currentUser) return
    if (!['platform_admin', 'admin', 'owner'].includes(currentUser.role)) return
    const needCommunity = !communities.some(c => c.id === CREAFI_MASTERMIND.community.id)
    const missingPlans = CREAFI_MASTERMIND.plans.filter(p => !plans.some(x => x.id === p.id))
    if (!needCommunity && !missingPlans.length) return
    if (needCommunity) setCommunities(cs => cs.some(c => c.id === CREAFI_MASTERMIND.community.id) ? cs : [...cs, CREAFI_MASTERMIND.community])
    if (missingPlans.length) setPlans(ps => { const have = new Set(ps.map(p => p.id)); return [...ps, ...missingPlans.filter(p => !have.has(p.id))] })
  }, [hydrated, currentUser?.id, communities, plans])

  // Crea'fi Genius — Group Mastermind ($3,500) seed/self-heal + Lite retirement. Admin-only,
  // additive, idempotent. (1) Inserts the Group community + its two plans (Pay in Full, 6-Month
  // Plan) if missing — both carry a Stripe Payment Link (Crea'fi account) so they check out
  // externally, not via the in-app Pulse checkout. (2) Retires the Lite plan from SALE by
  // flipping any still-active Lite plan row to isActive:false (storefront then hides it);
  // the community + content remain for grandfathered members, whose access is enrollment-driven.
  useEffect(() => {
    if (!hydrated || !currentUser) return
    if (!['platform_admin', 'admin', 'owner'].includes(currentUser.role)) return
    const needCommunity = !communities.some(c => c.id === CREAFI_GROUP.community.id)
    const missingPlans = CREAFI_GROUP.plans.filter(p => !plans.some(x => x.id === p.id))
    const activeLite = plans.some(p => p.id === CREAFI_LITE.plan.id && p.isActive)
    if (!needCommunity && !missingPlans.length && !activeLite) return
    if (needCommunity) setCommunities(cs => cs.some(c => c.id === CREAFI_GROUP.community.id) ? cs : [...cs, CREAFI_GROUP.community])
    if (missingPlans.length) setPlans(ps => { const have = new Set(ps.map(p => p.id)); return [...ps, ...missingPlans.filter(p => !have.has(p.id))] })
    if (activeLite) setPlans(ps => ps.map(p => p.id === CREAFI_LITE.plan.id ? { ...p, isActive: false } : p))
  }, [hydrated, currentUser?.id, communities, plans])

  // ── Self-healing repair: keep every Crea'fi module on the real course, released, and in order ──
  // Background: the hub_state sync is last-write-wins for modules/lessons, so a stale tab/device
  // repeatedly overwrote the server — orphaning modules to a phantom "creafi-way" course,
  // de-releasing them, and scrambling the order (capsules "disappeared"). A prior migration here
  // also re-LOCKED any module missing its flag, which the overwrites kept stripping. This replaces
  // that: whenever a Crea'fi module drifts off the live course, loses released, or lands out of the
  // canonical order, snap it back. Idempotent — a no-op once everything is correct.
  useEffect(() => {
    if (!hydrated || !currentUser) return
    if (!['platform_admin', 'admin', 'owner'].includes(currentUser.role)) return
    let course = courses.find(c => c.communityId === 'creafi')
    if (!course) {
      // Main course row went missing (deleted, or orphaned by a last-write-wins overwrite) —
      // recreate it so the released modules re-attach instead of rendering as locked/empty.
      // Idempotent: only fires when NO 'creafi' course exists; modules snap to it next render.
      const restored = { id: 'crs1791008045695', communityId: 'creafi', title: "Crea'fi Genius", description: 'Creative finance from mindset to the close — the core Crea\'fi curriculum.', coverUrl: '', order: 0, isPublished: true, createdAt: new Date().toISOString() }
      setCourses(cs => cs.some(c => c.communityId === 'creafi') ? cs : [...cs, restored])
      return
    }
    const ORDER = { 'cf-genius-intro': 1, 'mod-creafi-1': 2, 'mod-creafi-2': 3, 'mod-creafi-3': 4, 'mod-creafi-4': 5, 'cf-biz-structures': 6, 'cf-agent-outreach': 7, 'mod-creafi-7': 8, 'cf-bonus-birddog': 9, 'cf-bonus-zooms': 10, 'mod-ask-chad': 11 }
    const creafi = modules.filter(m => m.communityId === 'creafi')
    const drift = creafi.some(m => m.courseId !== course.id || m.released !== true || (ORDER[m.id] != null && m.order !== ORDER[m.id]))
    if (!drift) return
    setModules(ms => ms.map(m => m.communityId === 'creafi'
      ? { ...m, courseId: course.id, released: true, order: ORDER[m.id] != null ? ORDER[m.id] : m.order }
      : m))
  }, [hydrated, currentUser?.id, modules, courses])

  // ── One-time copy fix: Bird Dogging is the low-barrier way to get a deal & learn,
  // not "creative finance only." Self-terminating once the old wording is gone. ──
  useEffect(() => {
    if (!hydrated || !currentUser) return
    if (!['platform_admin', 'admin', 'owner'].includes(currentUser.role)) return
    if (!modules.some(m => m.communityId === 'creafi' && /into creative real estate/i.test(m.description || ''))) return
    const NEW_DESC = 'The lowest-barrier way to get your first deal done and learn the business — connect wholesaler deals to your buyers and get paid.'
    setModules(ms => ms.map(m => (m.communityId === 'creafi' && /into creative real estate/i.test(m.description || ''))
      ? { ...m, description: NEW_DESC } : m))
  }, [hydrated, currentUser?.id, modules])

  // ── One-time rename: "Bonus Zooms" → "Bonus Courses" (the module + its welcome lesson).
  // The seed never overwrites an existing module/lesson title, so flip the live records here.
  // Self-terminating once the old wording is gone. ──
  useEffect(() => {
    if (!hydrated || !currentUser) return
    if (!['platform_admin', 'admin', 'owner'].includes(currentUser.role)) return
    const modHit = modules.some(m => m.id === 'cf-bonus-zooms' && /bonus zooms/i.test(m.title || ''))
    const lesHit = lessons.some(l => l.id === 'cf-bonuszoom-01' && /bonus zooms/i.test(l.title || ''))
    if (!modHit && !lesHit) return
    if (modHit) setModules(ms => ms.map(m => (m.id === 'cf-bonus-zooms' && /bonus zooms/i.test(m.title || ''))
      ? { ...m, title: m.title.replace(/bonus zooms/ig, 'Bonus Courses') } : m))
    if (lesHit) setLessons(ls => ls.map(l => (l.id === 'cf-bonuszoom-01' && /bonus zooms/i.test(l.title || ''))
      ? { ...l, title: l.title.replace(/bonus zooms/ig, 'Bonus Courses') } : l))
  }, [hydrated, currentUser?.id, modules, lessons])

  // ── Auth (server-backed) ──────────────────────────────────────────────────
  const login = async (email, password) => {
    try {
      const { token, user } = await api.login(email, password)
      setSession({ token, user }); setCurrentUser(user)
      return user
    } catch (e) { return null }
  }
  const logout = () => { clearSession(); setCurrentUser(null); lastServer.current = {} }
  const register = async (communityId, data) => {
    try {
      const { token, user, member } = await api.register({ communityId, name: data.name, email: data.email, password: data.password, title: data.title, bio: data.bio, avatarUrl: data.avatarUrl })
      setMembers(prev => prev.some(m => m.id === member.id) ? prev : [...prev, member])
      setCommunities(prev => prev.map(c => c.id === communityId ? { ...c, memberCount: c.memberCount + 1 } : c))
      setSession({ token, user }); setCurrentUser(user)
      return user
    } catch (e) { return { error: e.message } }
  }
  const changePassword = async (_userId, oldPassword, newPassword) => {
    try { await api.changePassword(oldPassword, newPassword); return true } catch { return false }
  }

  // ── Notifications ─────────────────────────────────────────────────────────
  const pushNotification = (recipientId, type, message, link = '/') => {
    const notif = { id: `n${Date.now()}${Math.random()}`, recipientId, type, message, link, read: false, createdAt: new Date().toISOString() }
    setNotifications(prev => [notif, ...prev].slice(0, 100))
  }
  const markNotificationRead = (id) => setNotifications(prev => prev.map(n => n.id === id ? { ...n, read: true } : n))
  const markAllNotificationsRead = () => setNotifications(prev => prev.map(n => ({ ...n, read: true })))
  const clearNotifications = () => setNotifications([])

  // ── Points / Gamification ─────────────────────────────────────────────────
  const _awardBadge = (memberId, badge) => {
    setMembers(prev => prev.map(m => {
      if (m.id !== memberId) return m
      const badges = m.badges || []
      if (badges.includes(badge)) return m
      return { ...m, badges: [...badges, badge] }
    }))
  }
  const awardPoints = (memberId, amount) => {
    setMembers(prev => prev.map(m => {
      if (m.id !== memberId) return m
      const newPoints = (m.points || 0) + amount
      const badges = [...(m.badges || [])]
      if (newPoints >= 50  && !badges.includes('Active Member'))    badges.push('Active Member')
      if (newPoints >= 200 && !badges.includes('Top Contributor'))  badges.push('Top Contributor')
      if (newPoints >= 500 && !badges.includes('Community Legend')) badges.push('Community Legend')
      return { ...m, points: newPoints, badges }
    }))
  }
  const updateMemberRole = (memberId, role) => {
    setMembers(prev => prev.map(m => m.id === memberId ? { ...m, role } : m))
    if (role === 'admin')     _awardBadge(memberId, 'Admin')
    if (role === 'moderator') _awardBadge(memberId, 'Moderator')
  }
  // Member profile photo (stored as a small data URL on the member record).
  const setMemberAvatar = (memberId, avatarUrl) => {
    setMembers(prev => prev.map(m => m.id === memberId ? { ...m, avatarUrl } : m))
  }
  // Admin: mark/unmark a member's community-rules agreement as signed (for the roster + offline signers).
  const setMemberRules = (memberId, signed) => {
    setMembers(prev => prev.map(m => m.id === memberId ? { ...m, rulesSignedAt: signed ? (m.rulesSignedAt || new Date().toISOString().split('T')[0]) : null } : m))
  }
  // Course disclaimer: record (once) that the member watched/acknowledged the branded disclaimer intro.
  // After this the intro no longer auto-plays on every module; a written notice + replay link stays on each lesson.
  const setMemberDisclaimerAck = (memberId) => {
    setMembers(prev => prev.map(m => m.id === memberId && !m.disclaimerAckAt ? { ...m, disclaimerAckAt: new Date().toISOString() } : m))
  }
  // Admin: track whether a member's W-9 is on file (and an optional link to where it's stored).
  const setMemberW9 = (memberId, onFile, url) => {
    setMembers(prev => prev.map(m => m.id === memberId ? { ...m, w9OnFile: !!onFile, w9At: onFile ? (m.w9At || new Date().toISOString().split('T')[0]) : null, ...(url !== undefined ? { w9Url: url } : {}) } : m))
  }
  // Per-participant module drip-release: add/remove a moduleId on a member's releasedModules list.
  const setMemberModuleRelease = (memberId, moduleId, on) => {
    setMembers(prev => prev.map(m => {
      if (m.id !== memberId) return m
      const cur = Array.isArray(m.releasedModules) ? m.releasedModules : []
      const next = on ? [...new Set([...cur, moduleId])] : cur.filter(x => x !== moduleId)
      return { ...m, releasedModules: next }
    }))
  }

  // ── Messages ──────────────────────────────────────────────────────────────
  const sendMessage = (fromId, toId, content) => {
    const msg = { id: `msg${Date.now()}`, fromId, toId, content, createdAt: new Date().toISOString(), read: false }
    setMessages(prev => [...prev, msg])
    const sender = members.find(m => m.id === fromId)
    pushNotification(toId, 'message', `New message from ${sender?.name || 'Someone'}`, '/messages')
    return msg
  }
  const markMessageRead = (id) => setMessages(prev => prev.map(m => m.id === id ? { ...m, read: true } : m))
  const markConversationRead = (fromId, toId) => {
    setMessages(prev => prev.map(m => (m.fromId === fromId && m.toId === toId) ? { ...m, read: true } : m))
  }

  // ── Communities ───────────────────────────────────────────────────────────
  const createCommunity = (data) => {
    const c = { id: `c${Date.now()}`, slug: generateSlug(data.name), ...data,
      memberCount: 0, isLocked: true, lockedScreenLogo: null, createdAt: new Date().toISOString().split('T')[0] }
    setCommunities(prev => [...prev, c]); return c
  }
  const updateCommunity = (id, data) => setCommunities(prev => prev.map(c => c.id === id ? { ...c, ...data } : c))
  const updateCommunitySlug = (id, slug) => setCommunities(prev => prev.map(c => c.id === id ? { ...c, slug } : c))
  const upgradeEducatorPlan = (tier) => setEducatorPlan({ tier })
  const deleteCommunity = (id) => {
    setCommunities(prev => prev.filter(c => c.id !== id))
    setMembers(prev => prev.filter(m => m.communityId !== id))
    setEvents(prev => prev.filter(e => e.communityId !== id))
    setPosts(prev => prev.filter(p => p.communityId !== id))
    setPlans(prev => prev.filter(p => p.communityId !== id))
    setModules(prev => prev.filter(m => m.communityId !== id))
    setLessons(prev => prev.filter(l => l.communityId !== id))
    setEnrollments(prev => prev.filter(e => e.communityId !== id))
  }

  // ── Members ───────────────────────────────────────────────────────────────
  const addMember = (communityId, data) => {
    const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)]
    const m = { id: `m${Date.now()}`, communityId, ...data,
      role: data.role || 'member', points: data.points || 0, badges: data.badges || [],
      color, joinedAt: new Date().toISOString().split('T')[0] }
    setMembers(prev => [...prev, m])
    setCommunities(prev => prev.map(c => c.id === communityId ? { ...c, memberCount: c.memberCount + 1 } : c))
    return m
  }

  // ── Events ────────────────────────────────────────────────────────────────
  const addEvent    = (communityId, data) => { const e = { id: `e${Date.now()}`, communityId, ...data }; setEvents(prev => [...prev, e]); return e }
  const updateEvent = (id, data) => setEvents(prev => prev.map(e => e.id === id ? { ...e, ...data } : e))
  const deleteEvent = (id) => setEvents(prev => prev.filter(e => e.id !== id))

  // ── Posts ─────────────────────────────────────────────────────────────────
  const EMPTY_REACTIONS = { love: [], celebrate: [], clap: [], fire: [], star: [] }
  const addPost = (communityId, memberId, content, imageUrl = null, author = null) => {
    const p = {
      id: `p${Date.now()}`, communityId, memberId, content, type: 'introduction',
      authorName: author?.name || null, authorAvatar: author?.avatarUrl || null,
      imageUrl, reactions: { ...EMPTY_REACTIONS }, comments: [], createdAt: new Date().toISOString(),
    }
    setPosts(prev => [p, ...prev])
    awardPoints(memberId, 10)
    _awardBadge(memberId, 'First Post')
    // Notify community admins
    const admins = members.filter(m => m.communityId === communityId && (m.role === 'admin' || m.role === 'owner') && m.id !== memberId)
    const poster = members.find(m => m.id === memberId)
    admins.forEach(a => pushNotification(a.id, 'post', `${poster?.name || 'Someone'} posted in the community`, `/community/${communityId}`))
    return p
  }
  const reactToPost = (postId, reaction, userId = 'me') => {
    setPosts(prev => prev.map(p => {
      if (p.id !== postId) return p
      const reactions = { ...EMPTY_REACTIONS, ...(p.reactions || {}) }
      const list = reactions[reaction] || []
      const adding = !list.includes(userId)
      reactions[reaction] = adding ? [...list, userId] : list.filter(u => u !== userId)
      if (adding) {
        awardPoints(p.memberId, 2)
        const reactor = members.find(m => m.id === userId)
        if (reactor && p.memberId !== userId) {
          pushNotification(p.memberId, 'reaction', `${reactor.name} reacted to your post`, `/community/${p.communityId}`)
        }
      }
      return { ...p, reactions }
    }))
  }
  const addComment = (postId, memberId, content, author = null) => {
    setPosts(prev => prev.map(p => {
      if (p.id !== postId) return p
      const comment = { id: `c${Date.now()}`, memberId, content, authorName: author?.name || null, authorAvatar: author?.avatarUrl || null, createdAt: new Date().toISOString() }
      awardPoints(memberId, 5)
      if (p.memberId !== memberId) {
        const commenter = members.find(m => m.id === memberId)
        pushNotification(p.memberId, 'comment', `${commenter?.name || 'Someone'} commented on your post`, `/community/${p.communityId}`)
      }
      return { ...p, comments: [...(p.comments || []), comment] }
    }))
  }
  const deletePost = (postId) => setPosts(prev => prev.filter(p => p.id !== postId))

  // ── Plans ─────────────────────────────────────────────────────────────────
  const addPlan    = (communityId, data) => { const p = { id: `pl${Date.now()}`, communityId, ...data, isActive: true }; setPlans(prev => [...prev, p]); return p }
  const updatePlan = (id, data) => setPlans(prev => prev.map(p => p.id === id ? { ...p, ...data } : p))
  const deletePlan = (id) => setPlans(prev => prev.filter(p => p.id !== id))
  const togglePlan = (id) => setPlans(prev => prev.map(p => p.id === id ? { ...p, isActive: !p.isActive } : p))

  // ── Modules ───────────────────────────────────────────────────────────────
  const addModule = (communityId, data) => {
    const maxOrder = Math.max(0, ...modules.filter(m => m.communityId === communityId && (m.courseId || null) === (data.courseId || null)).map(m => m.order))
    const m = { id: `mod${Date.now()}`, communityId, ...data, order: maxOrder + 1, isPublished: data.isPublished ?? true }
    setModules(prev => [...prev, m]); return m
  }
  const updateModule  = (id, data) => setModules(prev => prev.map(m => m.id === id ? { ...m, ...data } : m))
  const deleteModule  = (id) => { setModules(prev => prev.filter(m => m.id !== id)); setLessons(prev => prev.filter(l => l.moduleId !== id)) }
  const reorderModule = (communityId, id, dir) => {
    setModules(prev => {
      const courseId = prev.find(m => m.id === id)?.courseId || null
      const inScope = m => m.communityId === communityId && (m.courseId || null) === courseId
      const cMods = [...prev.filter(inScope)].sort((a,b) => a.order - b.order)
      const rest  = prev.filter(m => !inScope(m))
      const idx   = cMods.findIndex(m => m.id === id)
      if (dir === 'up'   && idx > 0)               [cMods[idx-1], cMods[idx]]   = [cMods[idx], cMods[idx-1]]
      if (dir === 'down' && idx < cMods.length - 1) [cMods[idx],   cMods[idx+1]] = [cMods[idx+1], cMods[idx]]
      return [...rest, ...cMods.map((m,i) => ({ ...m, order: i+1 }))]
    })
  }

  // ── Lessons ───────────────────────────────────────────────────────────────
  const addLesson    = (moduleId, communityId, data) => {
    const maxOrder = Math.max(0, ...lessons.filter(l => l.moduleId === moduleId).map(l => l.order))
    const l = { id: `les${Date.now()}`, moduleId, communityId, ...data, order: maxOrder + 1, isPublished: data.isPublished ?? false }
    setLessons(prev => [...prev, l]); return l
  }
  const updateLesson = (id, data) => setLessons(prev => prev.map(l => l.id === id ? { ...l, ...data } : l))
  const deleteLesson = (id) => setLessons(prev => prev.filter(l => l.id !== id))

  // ── Courses ───────────────────────────────────────────────────────────────
  const addCourse = (communityId, data) => {
    const maxOrder = Math.max(0, ...courses.filter(c => c.communityId === communityId).map(c => c.order || 0))
    const c = { id: `crs${Date.now()}`, communityId, title: data.title, description: data.description || '', coverUrl: data.coverUrl || '', order: maxOrder + 1, isPublished: !!data.isPublished, createdAt: new Date().toISOString() }
    setCourses(prev => [...prev, c]); return c
  }
  const updateCourse = (id, data) => setCourses(prev => prev.map(c => c.id === id ? { ...c, ...data } : c))
  const deleteCourse = (id) => {
    setCourses(prev => prev.filter(c => c.id !== id))
    setModules(prev => prev.filter(m => m.courseId !== id))
    setLessons(prev => prev.filter(l => l.courseId !== id))
  }
  const reorderCourse = (communityId, id, dir) => {
    setCourses(prev => {
      const mine = [...prev.filter(c => c.communityId === communityId)].sort((a,b) => (a.order||0) - (b.order||0))
      const rest = prev.filter(c => c.communityId !== communityId)
      const idx = mine.findIndex(c => c.id === id)
      if (dir === 'up' && idx > 0) [mine[idx-1], mine[idx]] = [mine[idx], mine[idx-1]]
      if (dir === 'down' && idx < mine.length - 1) [mine[idx], mine[idx+1]] = [mine[idx+1], mine[idx]]
      return [...rest, ...mine.map((c,i) => ({ ...c, order: i+1 }))]
    })
  }

  // ── Replays (recordings of live sessions) ─────────────────────────────────
  const addReplay = (communityId, data) => {
    const r = { id: `rp${Date.now()}`, communityId, ...data, createdAt: new Date().toISOString() }
    setReplays(prev => [r, ...prev]); return r
  }
  const updateReplay = (id, data) => setReplays(prev => prev.map(r => r.id === id ? { ...r, ...data } : r))
  const deleteReplay = (id) => setReplays(prev => prev.filter(r => r.id !== id))

  // ── Lesson progress ───────────────────────────────────────────────────────
  const setLessonComplete = (memberId, lesson, done = true) => {
    const id = `${memberId}:${lesson.id}`
    setProgress(prev => {
      const rest = prev.filter(p => p.id !== id)
      return done ? [...rest, { id, memberId, lessonId: lesson.id, courseId: lesson.courseId || null, communityId: lesson.communityId, completedAt: new Date().toISOString() }] : rest
    })
  }

  // ── Enrollments ───────────────────────────────────────────────────────────
  const addEnrollment = (communityId, memberId, planId, amount) => {
    const e = { id: `en${Date.now()}`, communityId, memberId, planId, status: 'active',
      enrolledAt: new Date().toISOString().split('T')[0], amount }
    setEnrollments(prev => [...prev, e]); return e
  }

  // ── Educators ─────────────────────────────────────────────────────────────
  const addEducator    = (data) => { const e = { id: `edu${Date.now()}`, ...data, status: 'active', joinedAt: new Date().toISOString().split('T')[0] }; setEducators(prev => [...prev, e]); return e }
  const updateEducator = (id, data) => setEducators(prev => prev.map(e => e.id === id ? { ...e, ...data } : e))
  const deleteEducator = (id) => setEducators(prev => prev.filter(e => e.id !== id))

  // ── Brevo ─────────────────────────────────────────────────────────────────
  const saveBrevoSettings = (settings) => setBrevoSettings(prev => ({ ...prev, ...settings }))

  // ── Email Sequences ───────────────────────────────────────────────────────
  const addSequence    = (data) => { const s = { id: `seq${Date.now()}`, ...data, isActive: true }; setSequences(prev => [...prev, s]); return s }
  const updateSequence = (id, data) => setSequences(prev => prev.map(s => s.id === id ? { ...s, ...data } : s))
  const deleteSequence = (id) => setSequences(prev => prev.filter(s => s.id !== id))

  // ── Merch ───────────────────────────────────────────────────────────────────
  const addMerchItem = (communityId, data) => {
    const maxOrder = Math.max(0, ...merch.filter(m => m.communityId === communityId).map(m => m.order || 0))
    const item = { id: `mch${Date.now()}`, communityId, title: data.title, description: data.description || '', price: data.price || '', imageUrl: data.imageUrl || '', buyUrl: data.buyUrl || '', sizes: Array.isArray(data.sizes) ? data.sizes : [], order: maxOrder + 1, isPublished: !!data.isPublished }
    setMerch(prev => [...prev, item]); return item
  }
  const updateMerchItem = (id, data) => setMerch(prev => prev.map(m => m.id === id ? { ...m, ...data } : m))
  const deleteMerchItem = (id) => setMerch(prev => prev.filter(m => m.id !== id))

  // ── Contracts ─────────────────────────────────────────────────────────────────
  const addContract = (communityId, data) => {
    const maxOrder = Math.max(0, ...contracts.filter(c => c.communityId === communityId).map(c => c.order || 0))
    const item = { id: `ctr${Date.now()}`, communityId, title: data.title, category: data.category || 'Other', fileUrl: data.fileUrl || '', description: data.description || '', order: maxOrder + 1, isPublished: data.isPublished ?? true }
    setContracts(prev => [...prev, item]); return item
  }
  const updateContract = (id, data) => setContracts(prev => prev.map(c => c.id === id ? { ...c, ...data } : c))
  const deleteContract = (id) => setContracts(prev => prev.filter(c => c.id !== id))

  return (
    <AppContext.Provider value={{
      // State
      communities, members, events, posts, plans, modules, lessons, enrollments,
      educators, brevoSettings, educatorPlan, users, messages, notifications, sequences, currentUser,
      courses, replays, progress, merch, contracts,
      // Courses / replays / progress
      addCourse, updateCourse, deleteCourse, reorderCourse, addReplay, updateReplay, deleteReplay, setLessonComplete,
      // Merch
      addMerchItem, updateMerchItem, deleteMerchItem,
      // Contracts
      addContract, updateContract, deleteContract,
      // Auth
      login, logout, register, changePassword,
      // Notifications
      pushNotification, markNotificationRead, markAllNotificationsRead, clearNotifications,
      // Points
      awardPoints, updateMemberRole, setMemberModuleRelease, setMemberAvatar, setMemberRules, setMemberDisclaimerAck, setMemberW9,
      // Messages
      sendMessage, markMessageRead, markConversationRead,
      // Communities
      createCommunity, updateCommunity, updateCommunitySlug, deleteCommunity, upgradeEducatorPlan,
      // Members
      addMember,
      // Events
      addEvent, updateEvent, deleteEvent,
      // Posts
      addPost, reactToPost, addComment, deletePost,
      // Plans
      addPlan, updatePlan, deletePlan, togglePlan,
      // Modules
      addModule, updateModule, deleteModule, reorderModule,
      // Lessons
      addLesson, updateLesson, deleteLesson,
      // Enrollments
      addEnrollment,
      // Educators
      addEducator, updateEducator, deleteEducator,
      // Brevo
      saveBrevoSettings,
      // Sequences
      addSequence, updateSequence, deleteSequence,
    }}>
      {children}
    </AppContext.Provider>
  )
}

// ─── Subdomain handler ────────────────────────────────────────────────────────
function SubdomainHandler({ communities }) {
  const navigate = useNavigate()
  useEffect(() => {
    // On a community's own white-labeled domain, the community IS home. Funnel entry paths
    // (root, login, welcome) AND the host Dashboard into the community so nobody "logs in and
    // sees the Mpact host console." Admin tools (/admin, /analytics) stay reachable via direct
    // link and the sidebar.
    const p = window.location.pathname
    if (!['/', '', '/login', '/welcome', '/index.html', '/dashboard'].includes(p)) return
    const injected = window.__MPACT_COMMUNITY__
    if (injected) {
      const c = communities.find(c => c.slug === injected || c.id === injected || c.customDomain === injected)
      if (c) { navigate(`/community/${c.id}`, { replace: true }); return }
    }
    const hostname = window.location.hostname
    const base = getBaseDomain()
    if (hostname !== 'localhost' && hostname !== base && !hostname.endsWith('.' + base)) {
      const c = communities.find(c => c.customDomain === hostname)
      if (c) navigate(`/community/${c.id}`, { replace: true })
    }
  }, []) // eslint-disable-line
  return null
}

// ─── Protected Route ──────────────────────────────────────────────────────────
function RequireAuth({ children }) {
  const { currentUser } = useContext(AppContext)
  if (!currentUser) return <Navigate to="/login" replace />
  return children
}

// ─── App ──────────────────────────────────────────────────────────────────────
export default function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <InnerApp />
      </BrowserRouter>
    </AppProvider>
  )
}

function InnerApp() {
  const { communities, currentUser } = useContext(AppContext)
  const location = useLocation()
  // On a community's own address (name.ourmpact.com or a custom domain) the home route is that community.
  // The brand is injected into the HTML synchronously, so its id is available immediately — use it so we
  // route straight into the community on login instead of briefly falling back to /dashboard while the
  // full community record (with customDomain) is still loading from the server.
  const injected = typeof window !== 'undefined' ? window.__MPACT_COMMUNITY__ : null
  const brandForHome = typeof window !== 'undefined' ? window.__MPACT_BRAND__ : null
  const injectedCommunity = injected ? communities.find(c => c.slug === injected || c.id === injected || c.customDomain === injected) : null
  const homeCommunityId = injectedCommunity?.id || brandForHome?.id || null
  const home = homeCommunityId ? `/community/${homeCommunityId}` : '/dashboard'
  if (!currentUser) {
    const brand = typeof window !== 'undefined' ? window.__MPACT_BRAND__ : null
    return (
      <Routes>
        <Route path="/join/:slugOrId" element={<JoinPage />} />
        <Route path="/login" element={<LoginPage />} />
        {/* On a community's own domain, logged-out visitors land on the branded welcome page. */}
        <Route path="*" element={brand ? <WelcomeLanding /> : <LoginPage />} />
      </Routes>
    )
  }
  const onCommunity = location.pathname.startsWith('/community/')
  return (
    <>
      <SubdomainHandler communities={communities} />
      <div className="flex h-screen bg-gray-50 overflow-hidden">
        {/* Community pages use their own SubTo-style top nav — hide the left sidebar there. */}
        {!onCommunity && <Sidebar />}
        <div className="flex-1 overflow-auto">
          <Routes>
            <Route path="/"                   element={<Navigate to={home} replace />} />
            <Route path="/dashboard"          element={<Dashboard />} />
            <Route path="/admin"              element={<AdminDashboard />} />
            <Route path="/analytics"          element={<AnalyticsPage />} />
            <Route path="/messages"           element={<MessagesPage />} />
            <Route path="/messages/:memberId" element={<MessagesPage />} />
            <Route path="/join/:slugOrId"     element={<JoinPage />} />
            <Route path="/community/:id"      element={<CommunityView />} />
            <Route path="/community/:id/:tab" element={<CommunityView />} />
            <Route path="*"                   element={<Navigate to={home} replace />} />
          </Routes>
        </div>
      </div>
    </>
  )
}
