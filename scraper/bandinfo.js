// Kurzinfo zum Hauptact jedes Konzerts: MusicBrainz (Genre, Herkunft, Wikidata-Link) -> Wikidata
// (Artikeltitel) -> Wikipedia (erste zwei Sätze, deutsch bevorzugt). Wird nur geraten, wenn der Name
// bei MusicBrainz eindeutig ist; sonst bleibt die Karte ohne Kurzinfo.
// Ergebnisse (auch "kein Treffer") liegen in band-cache.json, damit jeder Lauf nur neue Namen abfragt.
//
//   node bandinfo.js test        Selbsttest (ohne Netz)
//   node bandinfo.js fill [N]    füllt den Cache für die Konzerte in ../public/events.json (max. N neue Namen)
import fs from 'fs'
import assert from 'assert'
import { fileURLToPath } from 'url'
import { extractArtists, looksLikeNonMusicEvent } from '../src/artists.js'

const CACHE_FILE = fileURLToPath(new URL('./band-cache.json', import.meta.url))
const UA = 'LiveLords/1.0 (+https://github.com/CornelliX/konzert-app)'
const HIT_DAYS = 180, MISS_DAYS = 30
const sleep = ms => new Promise(r => setTimeout(r, ms))

// Vergleichsform: Akzente, Groß/Klein, Satzzeichen und ein führendes "The" egal
export const norm = s => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, 'and').replace(/^the\s+/, '').replace(/[^\p{L}\p{N}]/gu, '')

// MusicBrainz-Suchtreffer, deren Name oder Alias genau dem gesuchten Namen entspricht (Score >= 95)
export function exactMatches(name, artists) {
  const n = norm(name)
  if (!n) return []
  return artists.filter(a => a.score >= 95 && [a.name, ...(a.aliases || []).map(x => x.name)].some(x => norm(x) === n))
}

// Erste zwei Sätze, ohne Klammern (Aussprache, Lebensdaten), höchstens ~220 Zeichen
const seg = new Intl.Segmenter('de-u-ss-standard', { granularity: 'sentence' })
export function shortText(extract, max = 220) {
  const clean = String(extract || '').replace(/\s*\([^()]*\)|\s*\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim()
  // ICU trennt in Node auch nach "z. B." oder "1. Januar": Segmente nach Abkürzung/Ordinalzahl wieder anhängen
  const sents = []
  for (const s of [...seg.segment(clean)].map(s => s.segment.trim()).filter(Boolean)) {
    if (sents.length && /(^|[\s(])(\p{L}|\d+|bzw|ca|usw|etc|Nr|St|Dr|geb|Jh|Jhd|vgl|engl|span|franz|ital)\.$/iu.test(sents.at(-1))) sents[sents.length - 1] += ' ' + s
    else sents.push(s)
  }
  let out = sents.slice(0, 2).join(' ')
  if (out.length > max) out = sents[0] || ''
  if (out.length > max) out = out.slice(0, max).replace(/\s+\S*$/, '') + ' …'
  return out
}

const COUNTRY = new Intl.DisplayNames('de', { type: 'region' })
// "aus …" braucht bei manchen Ländern den Artikel; XW/XE = weltweit/Europa (keine Angabe)
const LAND = { GB: 'Großbritannien', US: 'den USA', NL: 'den Niederlanden', CH: 'der Schweiz', TR: 'der Türkei', UA: 'der Ukraine', CZ: 'Tschechien', SK: 'der Slowakei', PH: 'den Philippinen', AE: 'den Vereinigten Arabischen Emiraten', XW: '', XE: '' }
// Deutscher Satz aus MusicBrainz-Daten, z. B. "Band aus Großbritannien, gegründet 2017."
export function mbSentence(a) {
  const what = a.type === 'Group' ? 'Band' : a.type === 'Orchestra' ? 'Orchester' : a.type === 'Choir' ? 'Chor'
    : a.type === 'Person' ? (a.gender === 'female' ? 'Musikerin' : a.gender === 'male' ? 'Musiker' : 'Musiker*in') : 'Musikprojekt'
  let land = ''
  try { if (/^[A-Z]{2}$/.test(a.country || '')) land = LAND[a.country] ?? COUNTRY.of(a.country) } catch {}
  const city = a['begin-area']?.name
  const from = city && land && city !== land ? `${city} (${land})` : city || land
  const year = a.type !== 'Person' && /^\d{4}/.test(a['life-span']?.begin || '') ? a['life-span'].begin.slice(0, 4) : ''
  if (!from && !year) return ''
  return `${what}${from ? ' aus ' + from : ''}${year ? ', gegründet ' + year : ''}.`
}

let lastMb = 0
async function get(url, isMb) {
  for (let i = 0; i < 6; i++) {
    if (isMb) { const wait = lastMb + 1100 - Date.now(); if (wait > 0) await sleep(wait); lastMb = Date.now() }
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } }).catch(() => null)
    if (res?.ok) return res.json()
    if (res?.status === 404) return null
    var last = res?.status || 'Netzfehler'
    await sleep(3000 * (i + 1))   // 503 (MusicBrainz global ausgelastet, kommt öfter vor) oder Netzfehler
  }
  throw new Error(last + ' ' + url)
}
const mb = path => get('https://musicbrainz.org/ws/2/' + path + (path.includes('?') ? '&' : '?') + 'fmt=json', true)

async function wikiSummary(lang, title) {
  const s = await get(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`)
  if (!s || s.type !== 'standard') return null
  return { text: shortText(s.extract), wiki: s.content_urls?.desktop?.page || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}` }
}

// Ohne MusicBrainz-Treffer: Wikipedia direkt (de, dann en), auch "Name (Band)" usw. Nur übernommen, wenn der
// Artikeltitel genau dem Namen entspricht und Kurzbeschreibung/erster Satz ihn als Musiker*in/Band ausweisen.
const MUSIC = { de: /(band|musiker|sänger|rapper|\bdj\b|liedermacher|komponist|musikgruppe|gitarrist|pianist|songwriter|orchester|\bchor\b|musikprojekt|hip-hop|duo\b.*musik|musik.*\bduo\b)/i,
  en: /\b(band|musician|singer|rapper|dj|songwriter|composer|guitarist|pianist|orchestra|choir|musical (duo|group|project)|hip hop|record producer)\b/i }
const QUAL = { de: ['', ' (Band)', ' (Musiker)', ' (Musikerin)', ' (Sänger)', ' (Sängerin)', ' (Rapper)'], en: ['', ' (band)', ' (musician)', ' (singer)', ' (rapper)'] }
export const wikiMatches = (name, lang, s) => s?.type === 'standard' && norm(s.title.replace(/\s*\([^()]*\)$/, '')) === norm(name)
  && ((first = shortText(s.extract, 400).split(/(?<=\.) /)[0]) => MUSIC[lang].test(first)
    && !/\b(song|lied|single|album|bezeichnung|begriff|war (ein|eine)|was (a|an))\b/i.test(first))()
export async function wikiOnly(name) {
  for (const lang of ['de', 'en']) for (const q of QUAL[lang]) {
    const s = await get(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent((name + q).replace(/ /g, '_'))}`)
    if (wikiMatches(name, lang, s)) return { genre: '', text: shortText(s.extract), wiki: s.content_urls?.desktop?.page || '' }
    if (!s) continue                                // kein Artikel: nächste Schreibweise
    if (q === '' && s.type === 'standard') break    // eindeutiger Artikel, aber keine Musik: Zusätze sinnlos
  }
  return null
}

// null = sicher kein (eindeutiger) Treffer; wirft bei Netzproblemen (dann nicht cachen)
export async function lookup(name) {
  const q = encodeURIComponent(`artist:"${name.replace(/["\\]/g, '')}"`)
  const found = exactMatches(name, (await mb(`artist/?query=${q}&limit=5`))?.artists || [])
  if (!found.length) return wikiOnly(name)
  // Mehrere gleichnamige Künstler: der mit Wikidata-Eintrag gewinnt, sonst kein Treffer
  let artist = null, qid = null
  for (const cand of found.slice(0, 3)) {
    const a = await mb(`artist/${cand.id}?inc=url-rels+genres`)
    const wd = a?.relations?.find(r => r.type === 'wikidata')?.url?.resource?.match(/Q\d+$/)?.[0]
    if (wd || found.length === 1) { artist = a; qid = wd; break }
  }
  if (!artist) return wikiOnly(name)
  const genre = (artist.genres || []).sort((x, y) => y.count - x.count).slice(0, 3)
    .map(g => g.name.replace(/(^|[\s-])\p{L}/gu, c => c.toUpperCase())).join(' · ')
  let links = {}
  if (qid) {
    const wd = await get(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=sitelinks&sitefilter=dewiki|enwiki&format=json&origin=*`)
    links = wd?.entities?.[qid]?.sitelinks || {}
  }
  const de = links.dewiki && await wikiSummary('de', links.dewiki.title)
  const mbText = mbSentence(artist)
  const en = !de?.text && !mbText && links.enwiki && await wikiSummary('en', links.enwiki.title)
  const pick = de?.text ? de : en?.text ? en : { text: mbText, wiki: links.dewiki || links.enwiki ? (de || en)?.wiki : '' }
  if (!genre && !pick.text) return wikiOnly(name)
  return { genre, text: pick.text, wiki: pick.wiki || '' }
}

// Hauptact; zusätzlich vor " - ", " // ", " | " abschneiden (Tourname, "ausverkauft", weitere Acts)
const mainAct = e => e.type === 'konzert' && !looksLikeNonMusicEvent(e.title)
  ? extractArtists(e.title)[0].split(/\s+[-–—|]\s+|\s*\/\/\s*/)[0].trim() || null : null

// Hängt bandInfo an die Konzerte; fragt höchstens maxNew noch unbekannte/abgelaufene Namen ab
export async function addBandInfo(events, maxNew = 100) {
  let cache = {}
  try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) } catch {}
  const today = new Date().toISOString().slice(0, 10)
  const ageDays = d => (Date.parse(today) - Date.parse(d)) / 864e5
  const todo = [...new Set(events.map(mainAct).filter(Boolean))].filter(n => {
    const c = cache[n.toLowerCase()]
    return !c || ageDays(c.t) > (c.info ? HIT_DAYS : MISS_DAYS)
  })
  let asked = 0, hits = 0, fails = 0
  const t0 = Date.now()
  for (const name of todo.slice(0, maxNew)) {
    try {
      const info = await lookup(name)
      cache[name.toLowerCase()] = { t: today, info }
      asked++; fails = 0; if (info) hits++
      if (asked % 25 === 0) fs.writeFileSync(CACHE_FILE, JSON.stringify(cache))
    } catch (err) {
      console.log('  Band-Info', name, err.message)
      if (++fails >= 5) { console.log('  Band-Infos: 5 Namen in Folge gescheitert, Abbruch'); break }
    }
  }
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache))
  console.log(`  Band-Infos: ${asked} Namen abgefragt (${hits} Treffer), ${Math.max(0, todo.length - maxNew)} offen, ${Math.round((Date.now() - t0) / 1000)} s`)
  for (const e of events) {
    const info = cache[mainAct(e)?.toLowerCase()]?.info
    if (info) e.bandInfo = info; else delete e.bandInfo
  }
  return events
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, n] = process.argv.slice(2)
  if (cmd === 'test') {
    const pulp = [{ name: 'Pulp', score: 100 }, { name: 'Slow Pulp', score: 74 }]
    assert.deepEqual(exactMatches('Pulp', pulp).map(a => a.name), ['Pulp'])
    assert.equal(exactMatches('Pulpo', pulp).length, 0)
    assert.equal(exactMatches('Beyonce', [{ name: 'Beyoncé', score: 100 }]).length, 1)
    assert.equal(exactMatches('Sigur Ros', [{ name: 'x', score: 98, aliases: [{ name: 'Sigur Rós' }] }]).length, 1)
    assert.equal(exactMatches('Pulp', [{ name: 'Pulp', score: 80 }]).length, 0)
    assert.equal(shortText('Die Band spielt z. B. Rock. Sie wurde am 1. Januar 1990 gegründet. Dritter Satz.'),
      'Die Band spielt z. B. Rock. Sie wurde am 1. Januar 1990 gegründet.')
    assert.equal(shortText('Max (* 1970 in Berlin) ist ein Sänger.'), 'Max ist ein Sänger.')
    assert.ok(shortText('a '.repeat(300)).length <= 222)
    assert.equal(mbSentence({ type: 'Group', country: 'GB', 'life-span': { begin: '2017' } }), 'Band aus Großbritannien, gegründet 2017.')
    assert.equal(mbSentence({ type: 'Person' }), '')
    assert.ok(wikiMatches('Kraftklub', 'de', { type: 'standard', title: 'Kraftklub', description: 'deutsche Rockband', extract: 'Kraftklub ist eine Band.' }))
    assert.ok(!wikiMatches('Leipzig', 'de', { type: 'standard', title: 'Leipzig', description: 'Stadt in Sachsen', extract: 'Leipzig ist eine Stadt.' }))
    assert.ok(!wikiMatches('Foo', 'de', { type: 'standard', title: 'Foobar (Band)', extract: 'Foobar ist eine Band.' }))
    assert.ok(wikiMatches('Foo', 'en', { type: 'standard', title: 'Foo (band)', extract: 'Foo is an American rock band.' }))
    assert.ok(!wikiMatches('Eisbär', 'en', { type: 'standard', title: 'Eisbär', extract: '"Eisbär" is a 1980 song by the Swiss band Grauzone.' }))
    assert.ok(!wikiMatches('Total', 'de', { type: 'standard', title: 'Total', extract: 'Total war eine US-amerikanische R&B-Girlgroup.' }))
    console.log('ok')
  } else if (cmd === 'recheck') {   // Fehlschläge im Cache einmal nur per Wikipedia nachprüfen
    const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))
    let hits = 0
    for (const [k, c] of Object.entries(cache)) if (!c.info && !c.w) {
      try { c.info = await wikiOnly(k); c.w = 1; if (c.info) { hits++; console.log(k, '->', c.info.text.slice(0, 80)) } } catch (err) { console.log(k, err.message) }
    }
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache))
    console.log('Wikipedia-Nachprüfung:', hits, 'neue Treffer')
  } else if (cmd === 'fill') {
    const file = fileURLToPath(new URL('../public/events.json', import.meta.url))
    await addBandInfo(JSON.parse(fs.readFileSync(file, 'utf8')), Number(n) || 100)
  }
}
