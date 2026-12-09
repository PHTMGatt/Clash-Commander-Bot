// `npm run preview`: writes the original brand art (assets/brand/*.svg) and one self-contained review
// page (docs/review/clan-identity.review.html). The cards on the page are the bot's REAL output for the
// API fixtures (fixture clan "Iron Wolves", not the live clan). No network, no Discord, no game artwork:
// every shape is drawn here in code.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createClient } = require('../src/coc');
const { createApp } = require('../src/app');
const { fixtureFetch } = require('../test/helpers/fakes');

const ROOT = path.join(__dirname, '..');
const PAL = {
  gold: { name: 'Forge gold', accent: '#E8A33D', hi: '#F6CF8A', deep: '#8A5A16' },
  crimson: { name: 'War crimson', accent: '#D64545', hi: '#F08A7E', deep: '#7A1F1F' },
};
const INK = '#0E1014', IRON = '#2B2F36', STEEL = '#8A93A3', BONE = '#ECE6D8';

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// A ridge line across the width: jagged, repeatable.
function ridge(seed, w, base, amp, step) {
  const r = rng(seed);
  let d = `M0 ${base}`;
  for (let x = 0; x <= w; x += step) d += ` L${x} ${(base - amp * (0.35 + 0.65 * r())).toFixed(1)}`;
  return `${d} L${w} 600 L0 600 Z`;
}
// A war banner on a pole: swallow-tailed cloth with one chevron.
function standard(x, y, h, p, flip = 1) {
  const w = h * 0.34;
  return `<g transform="translate(${x} ${y})"><rect x="-2" y="0" width="4" height="${h}" fill="${INK}"/>
    <path d="M${2 * flip} 6 h${w * flip} l${-w * 0.28 * flip} ${h * 0.16} l${w * 0.28 * flip} ${h * 0.16} h${-w * flip} Z" fill="${p.accent}"/>
    <path d="M${(2 + w * 0.2) * flip} ${6 + h * 0.1} l${w * 0.22 * flip} ${h * 0.06} l${-w * 0.22 * flip} ${h * 0.06}" fill="none" stroke="${INK}" stroke-width="3"/></g>`;
}
// Palisade watchtower silhouette with one lit slit.
function tower(x, y, s, p) {
  return `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-26 0 L-20 -120 L20 -120 L26 0 Z" fill="${INK}"/>
    <path d="M-34 -120 h68 v-22 h-12 v10 h-10 v-10 h-12 v10 h-10 v-10 h-12 Z" fill="${INK}"/>
    <path d="M-30 -142 L0 -176 L30 -142 Z" fill="${INK}"/><rect x="-4" y="-96" width="8" height="20" fill="${p.hi}"/></g>`;
}

function banner(p) { // 960x540, no text: Discord draws the server name over it
  const r = rng(7);
  const stars = Array.from({ length: 70 }, () => `<circle cx="${(r() * 960).toFixed(0)}" cy="${(r() * 250).toFixed(0)}" r="${(0.5 + r() * 1.1).toFixed(1)}" fill="${BONE}" opacity="${(0.25 + r() * 0.55).toFixed(2)}"/>`).join('');
  const stakes = Array.from({ length: 49 }, (_, i) => { const x = i * 20; const h = 44 + (i % 3) * 5; return `<path d="M${x} 540 V${540 - h} l8 -12 l8 12 V540 Z" fill="${INK}"/>`; }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">
  <rect width="960" height="540" fill="#14171d"/><rect y="250" width="960" height="290" fill="#1b1f27"/>
  ${stars}
  <circle cx="690" cy="300" r="118" fill="${p.accent}"/><circle cx="690" cy="300" r="118" fill="none" stroke="${p.deep}" stroke-width="6"/>
  <path d="${ridge(11, 960, 360, 110, 48)}" fill="#3a404b"/>
  <path d="${ridge(23, 960, 420, 90, 36)}" fill="#272b33"/>
  <path d="${ridge(31, 960, 470, 60, 30)}" fill="#191c22"/>
  ${tower(230, 500, 1.25, p)}${tower(770, 505, 0.9, p)}
  ${standard(330, 300, 200, p)}${standard(640, 360, 140, p, -1)}
  ${stakes}
  <rect y="534" width="960" height="6" fill="${p.accent}"/></svg>`;
}

function icon(p) { // 512x512 server icon: iron shield, one bold numeral, crossed blades behind
  const blade = (rot) => `<g transform="rotate(${rot} 256 256)"><rect x="246" y="40" width="20" height="330" fill="${STEEL}"/><path d="M246 40 L256 14 L266 40 Z" fill="${STEEL}"/><rect x="216" y="368" width="80" height="16" rx="3" fill="${p.deep}"/><rect x="246" y="384" width="20" height="60" fill="${INK}"/><circle cx="256" cy="452" r="14" fill="${p.accent}"/></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" fill="${IRON}"/>
  ${blade(38)}${blade(-38)}
  <path d="M256 92 L392 136 V262 C392 344 334 398 256 428 C178 398 120 344 120 262 V136 Z" fill="${INK}" stroke="${p.accent}" stroke-width="12" stroke-linejoin="round"/>
  <path d="M232 196 L270 170 H286 V340 H318 V366 H214 V340 H250 V214 L232 226 Z" fill="${p.accent}"/></svg>`;
}

function welcome(p) { // 1200x400 welcome card art (text is live text in the embed, not baked in)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 400" width="1200" height="400">
  <rect width="1200" height="400" fill="#14171d"/>
  <path d="${ridge(41, 1200, 330, 120, 50)}" fill="#272b33"/><path d="${ridge(52, 1200, 372, 70, 34)}" fill="#191c22"/>
  <circle cx="980" cy="210" r="92" fill="${p.accent}"/>
  ${tower(900, 392, 1.1, p)}${standard(1040, 150, 230, p)}
  <rect x="64" y="150" width="10" height="100" fill="${p.accent}"/>
  <rect y="394" width="1200" height="6" fill="${p.accent}"/></svg>`;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// The small part of Discord markdown the cards use.
// Discord timestamps are drawn as a reader in UTC would see them (mock: Discord shows each reader's own zone).
const hhmm = (s) => new Date(Number(s) * 1000).toISOString().slice(11, 16);
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/&lt;t:(\d+):R&gt;/g, '<span class="ts">in 1 hour</span>').replace(/&lt;t:(\d+):t&gt;/g, (_, x) => `<span class="ts">${hhmm(x)}</span>`).replace(/\n/g, '<br>');
function card(payload) {
  const e = payload.embeds[0].toJSON ? payload.embeds[0].toJSON() : payload.embeds[0];
  const hex = `#${(e.color ?? 0).toString(16).padStart(6, '0')}`;
  const fields = (e.fields || []).map((f) => `<div class="f${f.inline ? ' in' : ''}"><div class="fn">${md(f.name)}</div><div class="fv">${md(f.value)}</div></div>`).join('');
  const buttons = (payload.components || []).flatMap((r) => r.toJSON().components).map((b, i) => `<span class="btn${i ? ' sec' : ''}">${esc(b.label)}</span>`).join('');
  // A post the bot makes by itself carries a one-line headline above the card (what a phone shows).
  const head = payload.content ? `<div class="who">Clash Commander <span class="app">APP</span></div><div class="mc">${md(payload.content)}</div>` : '';
  return `<div class="msg">${head}<div class="embed" style="--bar:${hex}" data-own="${hex}"><div class="et">${md(e.title || '')}</div>${e.description ? `<div class="ed">${md(e.description)}</div>` : ''}<div class="fs">${fields}</div><div class="ef">${esc(e.footer?.text || '')}</div></div>${buttons ? `<div class="btns">${buttons}</div>` : ''}</div>`;
}

async function build() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-preview-'));
  const base = Date.UTC(2026, 11, 5, 12);
  const quiet = { warn() {}, error() {}, log() {} };
  const config = { discordToken: '', cocToken: 'x', clanTag: '%232Q82LRL', guildId: '', alertsChannelId: '', pollSeconds: 180, alertMinutes: [120], ownerIds: [], gamesSchedule: {}, dataDir };
  const app = createApp({ config, log: quiet, now: () => base, sendTo: async () => ({ id: 'x' }), sendDM: async () => {},
    coc: createClient({ token: 'x', clanTag: config.clanTag, fetchImpl: fixtureFetch({ now: () => base }), now: () => base, sleep: async () => {}, minIntervalMs: 0, baseDelayMs: 1 }) });
  const cards = {};
  // The posts the bot makes by itself, as they land in their channels (fixture war, fixture clock).
  const { loadFixture, cocTime } = require('../test/helpers/fakes');
  const war = require('../src/war');
  const intel = require('../src/intel');
  const { raidSummary, raidHeadline } = require('../src/raids');
  const w = loadFixture('clans_2Q82LRL_currentwar', base);
  const prep = { ...w, state: 'preparation', startTime: cocTime(base + 20 * 3600e3), endTime: cocTime(base + 44 * 3600e3) };
  const ended = { ...w, state: 'warEnded' };
  const season = { ...loadFixture('clans_2Q82LRL_capitalraidseasons', base).items[0], state: 'ended' };
  const clanMembers = loadFixture('clans_2Q82LRL', base).memberList;
  const posts = [
    ['war-alerts', { content: war.alertHeadline(w, base), embeds: [war.alertEmbed(w, { now: base })] }],
    ['war-status', { content: intel.matchupHeadline(prep, base), embeds: [intel.matchupEmbed(prep)] }],
    ['war-status', { content: intel.reportHeadline(ended), embeds: [intel.reportEmbed(ended)] }],
    ['raid-weekend', { content: raidHeadline({ season, clanMembers }), embeds: [raidSummary({ season, clanName: 'Iron Wolves', clanMembers, now: base })] }],
  ];
  try { for (const k of app.boards.KINDS) cards[k] = card(await app.boards.render(k)); } finally { await app.stop().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); }

  const brandDir = path.join(ROOT, 'assets', 'brand');
  fs.mkdirSync(brandDir, { recursive: true });
  for (const [id, p] of Object.entries(PAL)) {
    fs.writeFileSync(path.join(brandDir, `banner-${id}.svg`), banner(p));
    fs.writeFileSync(path.join(brandDir, `icon-${id}.svg`), icon(p));
    fs.writeFileSync(path.join(brandDir, `welcome-${id}.svg`), welcome(p));
  }
  const art = (fn) => Object.entries(PAL).map(([id, p]) => `<div class="v v-${id}">${fn(p)}</div>`).join('');
  const nav = [['COMMAND CENTER', ['start-here', 'commander']], ['WAR ROOM', ['war-status', 'war-calls', '🔊 War Table']], ['CLAN WAR LEAGUE', ['cwl-standings', 'cwl-talk']], ['CLAN CAPITAL', ['raid-weekend', 'capital-talk']]];
  const navHtml = (emoji) => nav.map(([c, chans], ci) => `<div class="cat">${emoji ? ['🧭 ', '⚔️ ', '🏆 ', '🏰 '][ci] : ''}${c}</div>${chans.map((n) => `<div class="ch">${n.startsWith('🔊') ? n : `<i>#</i> ${n}`}</div>`).join('')}`).join('');
  const els = [
    ['accent', 'Accent colour', [['gold', 'Forge gold'], ['crimson', 'War crimson']], 'Banner, icon, welcome art and the Start-here card.'],
    ['bars', 'Card colour bars', [['section', 'One colour per section'], ['single', 'Accent on every card']], 'War red, league violet, capital teal, or one accent everywhere.'],
    ['nav', 'Channel list', [['plain', 'Plain names'], ['emoji', 'Emoji on categories']], 'The four new categories; nothing existing is renamed.'],
    ['density', 'Card density', [['full', 'Full cards'], ['compact', 'Compact']], 'Compact hides the Top attackers / Our attackers lists (mock: CSS only).'],
    ['art', 'Welcome art', [['on', 'Art above the card'], ['off', 'Card only']], 'The strip above the Start-here card.'],
  ];
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>#1 Clan: command center preview</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#101216;color:#dbdee1;font:15px/1.4 "gg sans","Segoe UI",system-ui,sans-serif}
header{padding:20px 24px 8px}h1{font-size:20px;margin:0 0 4px}p.note{margin:0;color:#949ba4;max-width:70ch}
main{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:24px;padding:16px 24px 48px}@media(max-width:900px){main{grid-template-columns:1fr}}
h2{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#949ba4;margin:24px 0 8px}
.v svg{display:block;width:100%;height:auto;border-radius:8px}
body[data-accent=gold] .v-crimson,body[data-accent=crimson] .v-gold{display:none}
.top{display:grid;grid-template-columns:120px 1fr;gap:16px;align-items:start}.top .ic svg{border-radius:28px}
.server{display:grid;grid-template-columns:220px 1fr;background:#313338;border-radius:8px;overflow:hidden}@media(max-width:700px){.server{grid-template-columns:1fr}}
.side{background:#2b2d31;padding:12px 8px}.cat{font-size:12px;font-weight:700;color:#949ba4;margin:14px 8px 4px;letter-spacing:.02em}.ch{padding:5px 8px;color:#949ba4;border-radius:4px}.ch i{font-style:normal;opacity:.7}.ch:nth-of-type(2){background:#404249;color:#fff}
body[data-nav=plain] .nav-emoji,body[data-nav=emoji] .nav-plain{display:none}
.chat{padding:16px;display:grid;gap:16px}.msg{max-width:520px}
.embed{background:#2b2d31;border-left:4px solid var(--bar);border-radius:4px;padding:12px 16px}
.et{font-weight:700;color:#fff;margin-bottom:6px}.ed{margin-bottom:8px}.fs{display:flex;flex-wrap:wrap;gap:8px 16px}.f{flex:1 1 100%}.f.in{flex:1 1 28%}
.fn{font-weight:700;font-size:13px;color:#fff}.fv{font-size:14px}.ef{margin-top:10px;font-size:12px;color:#949ba4}.ts{background:#3b3d44;border-radius:3px;padding:0 3px}
.who{font-weight:600;color:#f2f3f5;margin-bottom:2px}.app{background:#5865f2;color:#fff;font-size:10px;border-radius:3px;padding:1px 4px;vertical-align:middle}.mc{margin-bottom:6px}.chan{font-size:12px;color:#949ba4;margin-bottom:4px}
.btns{margin-top:8px;display:flex;gap:8px}.btn{background:#5865f2;color:#fff;border-radius:4px;padding:7px 14px;font-weight:600;font-size:14px}.btn.sec{background:#4e5058}
body[data-density=compact] .f:not(.in):last-child{display:none}
body[data-art=off] .wart{display:none}.wart{max-width:520px;margin-bottom:8px}
aside{position:sticky;top:12px;align-self:start;background:#1a1c21;border:1px solid #2b2d31;border-radius:8px;padding:12px}
.el{padding:10px 0;border-bottom:1px solid #2b2d31}.el b{display:block}.el small{color:#949ba4;display:block;margin:2px 0 6px}
button{font:inherit;color:#dbdee1;background:#2b2d31;border:1px solid #3b3d44;border-radius:6px;padding:5px 9px;margin:0 4px 4px 0;cursor:pointer}
button[aria-pressed=true]{background:#dbdee1;color:#101216;border-color:#dbdee1}button:focus-visible{outline:2px solid #fff;outline-offset:2px}
.lc button[aria-pressed=true]{background:#23a55a;border-color:#23a55a;color:#fff}.lc .chg[aria-pressed=true]{background:#d9822b;border-color:#d9822b}
input{width:100%;font:inherit;background:#101216;color:#dbdee1;border:1px solid #3b3d44;border-radius:6px;padding:5px 8px}
#out{white-space:pre-wrap;font:12px/1.4 ui-monospace,monospace;background:#101216;border-radius:6px;padding:8px;margin-top:8px;display:none}
</style>
<body data-accent="gold" data-bars="section" data-nav="plain" data-density="full" data-art="on">
<header><h1>#1 Clan: command center preview</h1><p class="note">Draft, nothing is live. The cards are the bot's real output for test data (fixture clan "Iron Wolves"), drawn in a Discord-like frame (mock frame). All art is original, drawn in code; no game artwork. Switch each element, mark Like or Change, then Copy feedback.</p></header>
<main><div>
<h2 data-el="accent">Server icon and banner</h2>
<div class="top"><div class="ic">${art(icon)}</div><div>${art(banner)}</div></div>
<h2>How the new rooms look</h2>
<div class="server"><div class="side" data-el="nav"><div class="nav-plain">${navHtml(false)}</div><div class="nav-emoji">${navHtml(true)}</div></div>
<div class="chat"><div><div class="wart" data-el="art">${art(welcome)}</div>${cards.welcome}</div>${cards.warroom}${cards.league}${cards.capital}</div></div>
<h2>What the bot posts by itself (headline line, then the card)</h2>
<div class="server"><div class="side"></div><div class="chat">${posts.map(([ch, p]) => `<div><div class="chan"># ${ch}</div>${card(p)}</div>`).join('')}</div></div>
</div>
<aside><b>Elements</b>
${els.map(([id, name, vars, note]) => `<div class="el" data-id="${id}"><b>${name}</b><small>${note}</small>${vars.map(([v, l], i) => `<button data-set="${id}" data-v="${v}" aria-pressed="${i === 0}">${l}</button>`).join('')}<div class="lc"><button data-mark="like" aria-pressed="false">Like</button><button class="chg" data-mark="change" aria-pressed="false">Change</button></div><input placeholder="Note (optional)" aria-label="${name} note"></div>`).join('')}
<button id="copy" style="margin-top:10px">Copy feedback</button><div id="out"></div></aside></main>
<script>
const B=document.body;
const ACC={gold:'#E8A33D',crimson:'#D64545'};
function bars(){const a=ACC[B.dataset.accent];document.querySelectorAll('.embed').forEach(e=>{e.style.setProperty('--bar',B.dataset.bars==='single'||e.dataset.own==='#e8a33d'?a:e.dataset.own);});}
document.addEventListener('click',e=>{const t=e.target.closest('button');if(!t)return;
 if(t.dataset.set){B.dataset[t.dataset.set]=t.dataset.v;t.parentNode.querySelectorAll('[data-set]').forEach(b=>b.setAttribute('aria-pressed',b===t));bars();}
 else if(t.dataset.mark){const on=t.getAttribute('aria-pressed')!=='true';t.parentNode.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed','false'));t.setAttribute('aria-pressed',on);}
 else if(t.id==='copy'){const r=window.reviewResult();const s=JSON.stringify(r,null,1);const o=document.getElementById('out');o.textContent=s;o.style.display='block';navigator.clipboard&&navigator.clipboard.writeText(s).catch(()=>{});}});
window.reviewResult=()=>({id:'clash-commander-clan-identity-2026-12-05',elements:[...document.querySelectorAll('.el')].map(el=>({id:el.dataset.id,variant:B.dataset[el.dataset.id],mark:(el.querySelector('.lc [aria-pressed=true]')||{dataset:{}}).dataset.mark||null,note:el.querySelector('input').value}))});
bars();
</script></body></html>`;
  const outDir = path.join(ROOT, 'docs', 'review');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'clan-identity.review.html');
  fs.writeFileSync(out, html);
  return { out, bytes: html.length, cards: Object.keys(cards) };
}

if (require.main === module) build().then((r) => console.log(`Wrote ${r.out} (${Math.round(r.bytes / 1024)} KB) and assets/brand/*.svg. Fixture data only.`), (e) => { console.error(e); process.exit(1); });
module.exports = { build, banner, icon, welcome, PAL };
