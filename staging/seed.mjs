// Seed the isolated staging DB with synthetic reference content: communities (the shared
// creafi hub + the lite/mastermind tiers), one APPROVED plan per tier (so provisioning never
// has to auto-create one), and gated lessons / replays / events that exercise the content
// access matrix. No real customer data. Idempotent: re-running overwrites the same keys.
import mysql from 'mysql2/promise'

const DB = process.env.DATABASE_URL || 'mysql://root@127.0.0.1:3306/mpact_staging'
if (!/stag/i.test(DB)) { console.error('Refusing to seed a non-staging DB:', DB); process.exit(1) }
const pool = mysql.createPool(DB)
const put = (k, v) => pool.query('INSERT INTO hub_state (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', [k, JSON.stringify(v)])

const communities = [
  { id: 'creafi',            slug: 'creafi',            name: "Crea'fi Genius",            description: 'Main hub', color: '#111', checkout: 'external' },
  { id: 'creafi-lite',       slug: 'creafi-lite',       name: "Crea'fi Genius Lite",       description: 'Lite tier', color: '#2a6', checkout: 'external' },
  { id: 'creafi-mastermind', slug: 'creafi-mastermind', name: "Crea'fi Mastermind",        description: 'Mastermind', color: '#a26', checkout: 'external' },
]

// One approved, non-auto-created plan per tier. communityId === tier (enrollment grants that tier).
const plans = [
  { id: 'pl_creafi_full',          communityId: 'creafi',            name: "Crea'fi Genius",      price: 47,   interval: 'month', isActive: true, autoCreated: false },
  { id: 'pl_creafi_lite_monthly',  communityId: 'creafi-lite',       name: "Crea'fi Genius Lite", price: 27,   interval: 'month', isActive: true, autoCreated: false },
  { id: 'pl_creafi_mastermind',    communityId: 'creafi-mastermind', name: "Crea'fi Mastermind",  price: 1500, interval: 'once',  isActive: true, autoCreated: false, installments: 5 },
]

// Lessons: LITE content, FULL (premium) content, and a free preview. communityId gates delivery.
const lessons = [
  { id: 'les_fund_1',  communityId: 'creafi-lite', courseId: 'crs_cff', title: 'Creative Finance Fundamentals 1', body: 'LITE-ONLY BODY: seller finance basics', isFreePreview: false },
  { id: 'les_whole_1', communityId: 'creafi-lite', courseId: 'crs_wf',  title: 'Wholesaling Fundamentals 1',      body: 'LITE-ONLY BODY: assignment contracts', isFreePreview: false },
  { id: 'les_deallab', communityId: 'creafi',      courseId: 'crs_dl',  title: 'Deal Lab Advanced',               body: 'PREMIUM BODY: must not reach a Lite member', isFreePreview: false },
  { id: 'les_preview', communityId: 'creafi',      courseId: 'crs_dl',  title: 'Free Preview',                    body: 'PUBLIC PREVIEW BODY: everyone may see', isFreePreview: true },
]

// Replays: recordings gated per tier.
const replays = [
  { id: 'rep_moneymaker', communityId: 'creafi-lite',       title: 'Money Maker Call', videoUrl: 'https://videos.example/mm.mp4', isPublished: true },
  { id: 'rep_campfire',   communityId: 'creafi',            title: 'Campfire (premium)', videoUrl: 'https://videos.example/cf.mp4', isPublished: true, notes: 'Full breakdown: https://videos.example/cf.mp4' },
  { id: 'rep_mm_only',    communityId: 'creafi-mastermind', title: 'Mastermind Session', videoUrl: 'https://videos.example/mastermind.mp4', isPublished: true },
]

// Events: liveUrl (Zoom link w/ passcode) must be stripped for non-entitled members.
const events = [
  { id: 'ev_pulse_elite', communityId: 'creafi-lite',       title: 'Pulse Elite Call', date: '2026-12-10', time: '18:00', liveUrl: 'https://zoom.us/j/111?pwd=LITE', description: 'Join Zoom https://zoom.us/j/111 passcode LITE' },
  { id: 'ev_deal_lab',    communityId: 'creafi',            title: 'Deal Lab Live',    date: '2026-12-11', time: '18:00', liveUrl: 'https://zoom.us/j/222?pwd=FULL', description: 'Premium Zoom https://zoom.us/j/222 passcode FULL' },
  { id: 'ev_wrapup',      communityId: 'creafi',            title: 'Weekly Wrap-up',   date: '2026-12-12', time: '12:00', liveUrl: 'https://zoom.us/j/333?pwd=WRAP', description: 'Genius-only Zoom https://zoom.us/j/333 passcode WRAP' },
  { id: 'ev_mm',          communityId: 'creafi-mastermind', title: 'Mastermind Hotseat', date: '2026-12-13', time: '15:00', liveUrl: 'https://zoom.us/j/444?pwd=MM', description: 'Mastermind Zoom https://zoom.us/j/444 passcode MM' },
]

const courses = [
  { id: 'crs_cff', communityId: 'creafi-lite', title: 'Creative Finance Fundamentals' },
  { id: 'crs_wf',  communityId: 'creafi-lite', title: 'Wholesaling Fundamentals' },
  { id: 'crs_dl',  communityId: 'creafi',      title: 'Deal Lab' },
]

await put('communities', communities)
await put('plans', plans)
await put('lessons', lessons)
await put('replays', replays)
await put('events', events)
await put('courses', courses)
// Leave members/enrollments to the test matrix so each run starts from a known baseline,
// but ensure the keys exist.
const [[m]] = await pool.query("SELECT COUNT(*) n FROM hub_state WHERE k='members'")
if (!m.n) { await put('members', []); await put('enrollments', []) }

console.log('Seeded staging reference content: communities, plans(approved), lessons, replays, events, courses.')
await pool.end()
