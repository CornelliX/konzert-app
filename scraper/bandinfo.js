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

// Erster Satz, ohne Klammern (Aussprache, Lebensdaten), höchstens ~200 Zeichen
const seg = new Intl.Segmenter('de-u-ss-standard', { granularity: 'sentence' })
export function shortText(extract, max = 200) {
  const clean = String(extract || '').replace(/\s*\([^()]*\)|\s*\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim()
  // ICU trennt in Node auch nach "z. B." oder "1. Januar": Segmente nach Abkürzung/Ordinalzahl wieder anhängen
  const sents = []
  for (const s of [...seg.segment(clean)].map(s => s.segment.trim()).filter(Boolean)) {
    if (sents.length && /(^|[\s(])(\p{L}|\d+|bzw|ca|usw|etc|Nr|St|Dr|geb|Jh|Jhd|vgl|engl|span|franz|ital)\.$/iu.test(sents.at(-1))) sents[sents.length - 1] += ' ' + s
    else sents.push(s)
  }
  let out = sents[0] || ''
  if (out.length > max) out = out.slice(0, max).replace(/\s+\S*$/, '') + ' …'
  return out
}

const COUNTRY = new Intl.DisplayNames('de', { type: 'region' })
// Herkunftsland für die Kartenzeile (deutsch, Nominativ); XW/XE = weltweit/Europa (keine Angabe)
const LAND_NOM = { GB: 'Großbritannien', US: 'USA', XW: '', XE: '' }
export const landOf = code => { try { return /^[A-Z]{2}$/.test(code || '') ? LAND_NOM[code] ?? COUNTRY.of(code) : '' } catch { return '' } }
const WD_LAND = { 'Vereinigte Staaten': 'USA', 'Vereinigtes Königreich': 'Großbritannien', 'Königreich der Niederlande': 'Niederlande', 'Bundesrepublik Deutschland': 'Deutschland' }
// Ländername (en/de, auch "den USA") -> Code; MusicBrainz nennt als Ort oft nur das Land, und das englisch
const REGION_CODE = new Map(['en', 'de'].flatMap(l => { const d = new Intl.DisplayNames(l, { type: 'region' }); const out = []
  for (let i = 0; i < 676; i++) { const c = String.fromCharCode(65 + i / 26 | 0, 65 + i % 26); try { const n = d.of(c); if (n !== c) out.push([n.toLowerCase(), c]) } catch {} }
  return out }).concat([['den usa', 'US'], ['usa', 'US'], ['großbritannien', 'GB'], ['england', 'GB'], ['schottland', 'GB'], ['wales', 'GB'], ['den niederlanden', 'NL'], ['der schweiz', 'CH'],
  ['der türkei', 'TR'], ['der ukraine', 'UA'], ['der slowakei', 'SK'], ['den philippinen', 'PH'], ['den vereinigten arabischen emiraten', 'AE']]))
export const regionCode = name => REGION_CODE.get(String(name || '').trim().toLowerCase()) || ''
// Deutscher Satz aus MusicBrainz-Daten ohne Land (das steht neben dem Genre), z. B. "Band aus Leipzig, gegründet 2012."
export function mbSentence(a) {
  const what = a.type === 'Group' ? 'Band' : a.type === 'Orchestra' ? 'Orchester' : a.type === 'Choir' ? 'Chor'
    : a.type === 'Person' ? (a.gender === 'female' ? 'Musikerin' : a.gender === 'male' ? 'Musiker' : 'Musiker*in') : 'Musikprojekt'
  const city = regionCode(a['begin-area']?.name) ? '' : a['begin-area']?.name || ''
  const year = a.type !== 'Person' && /^\d{4}/.test(a['life-span']?.begin || '') ? a['life-span'].begin.slice(0, 4) : ''
  if (!city && !year) return ''
  return `${what}${city ? ' aus ' + city : ''}${year ? ', gegründet ' + year : ''}.`
}
// Alte Cache-Sätze ("Band aus Leipzig (Deutschland), gegründet 2012.") in Satz ohne Land + Land zerlegen
export function splitMbSentence(text) {
  const m = String(text).match(/^(Band|Orchester|Chor|Musikerin|Musiker\*in|Musiker|Musikprojekt)(?: aus (.+?))?(, gegründet \d{4})?\.$/)
  if (!m) return null
  let city = m[2] || '', code = ''
  const paren = city.match(/^(.+) \((.+)\)$/)
  if (paren) { city = paren[1]; code = regionCode(paren[2]) }
  if (regionCode(city)) { code = regionCode(city); city = '' }
  return { land: landOf(code), text: city || m[3] ? `${m[1]}${city ? ' aus ' + city : ''}${m[3] || ''}.` : '' }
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
  throw new Error(last + ' ' + url.replace(/api_key=[^&]*/, 'api_key=***'))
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

const cap = s => s.replace(/(^|[\s-])\p{L}/gu, c => c.toUpperCase())
// Einheitliche Schreibweise: jedes Wort groß, Abkürzungen ganz groß, Dubletten raus
export const fixGenre = g => [...new Map(String(g || '').split(/\s*·\s*/).filter(Boolean)
  .map(x => cap(x.trim()).replace(/(?<![\p{L}])(r&b|edm|idm|ebm|ndw|dnb|uk|dj|mc|nyc|aor|uk|us)(?![\p{L}])/giu, m => m.toUpperCase())
    .replace(/(?<=\s)(Für|Und|Der|Die|Das|Of|And|The|N|De|La|Y)(?=\s)/g, m => m.toLowerCase()))
  .map(x => [x.toLowerCase(), x])).values()].join(' · ')

// Genre, wenn MusicBrainz keins hat (nur für schon erkannte Artists, nie zum Erkennen):
// Last.fm-Tags (Schlüssel in lastfm.key bzw. LASTFM_API_KEY) -> Wikidata P136 -> Apple-Music-Genre
const LASTFM_KEY = process.env.LASTFM_API_KEY || (() => { try { return fs.readFileSync(fileURLToPath(new URL('./lastfm.key', import.meta.url)), 'utf8').trim() } catch { return '' } })()
// Last.fm-Tags sind frei vergeben ("seen live", "german", "Keyboard", "Rock im Park 2025"): nur Tags mit Genre-Wort, ohne Zahl/Ort
const GENRE_WORD = /(rock|pop|punk|metal|jazz|soul|folk|blues|rap|hip.?hop|house|techno|wave|core|gaze|indie|electr|ambient|country|reggae|ska\b|dub|funk|disco|r&b|rnb|grunge|emo\b|songwriter|chanson|schlager|klassik|classical|gothic|goth\b|doom|crust|noise|drone|trance|bass|step|grime|trap|swing|latin|salsa|cumbia|afro|psych|prog|kraut|slowcore|liedermacher|americana|bluegrass|gospel|opera|oper\b|kabarett|cabaret|comedy|poetry|experimental|avant|lo.?fi|garage|surf|rockabilly|synth|industrial|ebm|edm|dnb|drum and bass|jungle|breakbeat|dancehall|neue deutsche welle|ndw|klezmer|fado|flamenco|tango|bossa|samba|minimal|screamo|math|shoegaze|dream|chill|downtempo|trip|beat|brass|world|acoustic|instrumental|grind|thrash|sludge|stoner|deathrock|darkwave|post-|neo-|nu |dance|lounge|a cappella|choral|orchestral|big band|volksmusik|blasmusik|polka|chiptune|vaporwave|ballad)/i
const PLACES = new Set(['bayern', 'bavaria', 'sachsen', 'saxony', 'thüringen', 'ruhrgebiet', 'nrw', 'europe', 'europa', 'scandinavia', 'balkan',
  ...['en', 'de'].flatMap(l => { const d = new Intl.DisplayNames(l, { type: 'region' }); const out = []
    for (let i = 0; i < 676; i++) { const c = String.fromCharCode(65 + i / 26 | 0, 65 + i % 26); try { const n = d.of(c); if (n !== c) out.push(n.toLowerCase()) } catch {} }
    return out })])
const isGenreTag = t => GENRE_WORD.test(t) && !/\d|seen live|favou?rite|vocalist|albums? i own/i.test(t) && !PLACES.has(t.toLowerCase())
  && !/^\p{L}+(ian|ish)$/u.test(t)
export function lastfmGenre(tags) {
  return fixGenre(tags.filter(t => t.count >= 10 && isGenreTag(t.name.trim())).slice(0, 3).map(t => t.name.trim().toLowerCase()).join(' · '))
}
async function lastfm(name) {
  if (!LASTFM_KEY) return ''
  const r = await get(`https://ws.audioscrobbler.com/2.0/?method=artist.gettoptags&autocorrect=0&format=json&artist=${encodeURIComponent(name)}&api_key=${LASTFM_KEY}`)
  return lastfmGenre(r?.toptags?.tag || [])
}
const ITUNES_SKIP = /^(europa|comedy|hörbücher|hörspiele|kinder.*|soundtrack|weihnachten|musik|music|spoken word|fitness.*|karaoke)$/i
let lastItunes = 0
async function itunes(name) {
  const wait = lastItunes + 3100 - Date.now(); if (wait > 0) await sleep(wait); lastItunes = Date.now()   // Apple: ca. 20/min
  const r = await get(`https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=musicArtist&limit=5&country=DE`)
  const g = r?.results?.find(a => norm(a.artistName) === norm(name))?.primaryGenreName || ''
  return ITUNES_SKIP.test(g) ? '' : fixGenre(g)
}
// Nur echte Spotify-Artist-Profile (MusicBrainz-Link oder Wikidata P1902), nie geraten
export const spotifyArtistUrl = v => /^[0-9A-Za-z]{22}$/.test(v || '') ? 'https://open.spotify.com/artist/' + v
  : (String(v || '').match(/^https:\/\/open\.spotify\.com\/artist\/([0-9A-Za-z]{22})$/) ? v : '')
// Wikidata zum Wikipedia-Artikel: Genres (P136), Herkunftsland (P495, bei Personen Staatsbürgerschaft P27), Spotify-ID (P1902)
async function wdFacts(wiki) {
  const m = wiki?.match(/^https:\/\/(de|en)\.wikipedia\.org\/wiki\/(.+)$/)
  if (!m) return {}
  const r = await get(`https://www.wikidata.org/w/api.php?action=wbgetentities&sites=${m[1]}wiki&titles=${m[2]}&props=claims&format=json`)
  const cl = Object.values(r?.entities || {})[0]?.claims || {}
  const ids = p => (cl[p] || []).map(c => c.mainsnak.datavalue?.value.id).filter(Boolean)
  const genres = ids('P136').slice(0, 3), land = ids('P495')[0] || ids('P27')[0]
  const spotify = spotifyArtistUrl(cl.P1902?.[0]?.mainsnak.datavalue?.value)
  const all = [...genres, land].filter(Boolean)
  if (!all.length) return { spotify }
  const l = await get(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${all.join('|')}&props=labels&languages=de|en&format=json`)
  const label = i => l?.entities?.[i]?.labels?.de?.value || l?.entities?.[i]?.labels?.en?.value || ''
  const ln = land ? label(land) : ''
  return { genre: fixGenre(genres.map(label).filter(Boolean).join(' · ')), land: WD_LAND[ln] ?? ln, spotify }
}
// Ergänzt fehlendes Land, Genre und Spotify-Profil (Wikidata)
export async function enrich(name, info) {
  if (!info) return info
  const f = info.wiki && (!info.land || !info.genre || !info.spotify) ? await wdFacts(info.wiki) : {}
  info.land = info.land || f.land || ''
  info.spotify = info.spotify || f.spotify || ''
  if (!info.genre) info.genre = await lastfm(name) || f.genre || await itunes(name)
  info.genre = fixGenre(info.genre)
  return info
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
  const genre = (artist.genres || []).sort((x, y) => y.count - x.count).slice(0, 3).map(g => cap(g.name)).join(' · ')
  let links = {}
  if (qid) {
    const wd = await get(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=sitelinks&sitefilter=dewiki|enwiki&format=json&origin=*`)
    links = wd?.entities?.[qid]?.sitelinks || {}
  }
  const de = links.dewiki && await wikiSummary('de', links.dewiki.title)
  const mbText = mbSentence(artist)
  const en = !de?.text && !mbText && links.enwiki && await wikiSummary('en', links.enwiki.title)
  const pick = de?.text ? de : en?.text ? en : { text: mbText, wiki: links.dewiki || links.enwiki ? (de || en)?.wiki : '' }
  if (!genre && !pick.text && !landOf(artist.country)) return wikiOnly(name)
  const spotify = artist.relations?.map(r => spotifyArtistUrl(r.url?.resource)).find(Boolean) || ''
  return { genre, land: landOf(artist.country), text: pick.text, wiki: pick.wiki || '', spotify }
}

// Weitere Schreibweisen, wenn der ganze Name nichts findet: Tour-/Absage-Zusätze ab, Teile vor/nach ":",
// erster von mehreren Acts ("Bonez MC & RAF Camora" -> "Bonez MC"). Reihenfolge = Priorität.
const TAIL = /\s+(?:\d+(?:st|nd|rd|th)?\s+anniversary|anniversary|(?:[\w/]+\s+)?tour\b|verschoben|abgesagt|ausverkauft|sold out|live (?:in|at)|with special guests?|präsentiert|presents|pres\.|album release|record release|release party)\b.*$/i
export function variants(name) {
  const out = []
  const add = v => { v = v.replace(/^[\s"„“”«»‚‘’'.,:;!?•-]+|[\s"„“”«»‚‘’'.,:;!?•-]+$/g, ''); if (v.length >= 2 && !/^\d+$/.test(v) && !out.includes(v)) out.push(v) }
  const base = name.replace(/[„“”"«»]/g, '').replace(TAIL, '').trim()
  add(base)
  // "X: Y": nur nach Verschiebungs-Hinweis der Teil danach ("Verschoben: Mine"), sonst der davor ("Candlelight: Coldplay" ist ein Tribute)
  const [pre, ...rest] = base.split(/\s*:\s*/)
  if (rest.length) add(/^(verschoben|neuer termin|new date|nachholtermin|zusatzkonzert|zusatzshow)$/i.test(pre) ? rest.join(': ') : pre)
  for (const v of [...out]) add(v.split(/\s+(?:&|\+|und|and|x|meets|with|w\/|feat\.?|ft\.?|vs\.?)\s+/i)[0])
  return out.filter(v => v.toLowerCase() !== name.toLowerCase() && !looksLikeNonMusicEvent(v))
}

// Last.fm als letzte Quelle für unbekannte Namen, aber nur mit deutscher Bio (sonst zu viele Verwechslungen:
// Last.fm legt gleichnamige Künstler zusammen); Bios, die mehrere Künstler aufzählen, zählen nicht
export async function lastfmOnly(name) {
  if (!LASTFM_KEY) return null
  const r = await get(`https://ws.audioscrobbler.com/2.0/?method=artist.getinfo&autocorrect=0&lang=de&format=json&artist=${encodeURIComponent(name)}&api_key=${LASTFM_KEY}`)
  const a = r?.artist
  if (!a || norm(a.name) !== norm(name)) return null
  const bio = String(a.bio?.summary || '').replace(/<a [^>]*>.*?<\/a>/g, '').replace(/<[^>]+>/g, '').trim()
  if (!bio || /mehrere|verschiedene|there (are|is) (more than|multiple|several|at least)|1\)/i.test(bio)) return null
  if ((bio.match(/\b(ist|sind|eine?|der|die|das|und|aus|wurde)\b/g) || []).length < 3) return null   // nicht deutsch
  const text = shortText(bio)
  if (!MUSIC.de.test(text)) return null
  return { genre: await lastfm(name), land: '', text, wiki: a.url || '' }
}

// Ganze Kette für einen Namen: erst der Name selbst, dann die Varianten (MusicBrainz/Wikipedia), zuletzt Last.fm
export async function findArtist(name, skipFull = false) {
  const vs = variants(name)
  for (const v of skipFull ? vs : [name, ...vs]) { const info = await lookup(v); if (info) return info }
  for (const v of [name, ...vs]) { const info = await lastfmOnly(v); if (info) return info }
  return null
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
      const info = await findArtist(name)
      await enrich(name, info)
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
    if (info) e.bandInfo = { ...info, genre: fixGenre(info.genre) }; else delete e.bandInfo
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
    assert.equal(shortText('Die Band spielt z. B. Rock und wurde am 1. Januar 1990 gegründet. Zweiter Satz.'),
      'Die Band spielt z. B. Rock und wurde am 1. Januar 1990 gegründet.')
    assert.equal(shortText('Max (* 1970 in Berlin) ist ein Sänger.'), 'Max ist ein Sänger.')
    assert.ok(shortText('a '.repeat(300)).length <= 222)
    assert.equal(mbSentence({ type: 'Group', country: 'GB', 'life-span': { begin: '2017' } }), 'Band, gegründet 2017.')
    assert.equal(mbSentence({ type: 'Group', 'begin-area': { name: 'Switzerland' }, 'life-span': { begin: '2022' } }), 'Band, gegründet 2022.')
    assert.equal(mbSentence({ type: 'Group', 'begin-area': { name: 'Leipzig' } }), 'Band aus Leipzig.')
    assert.equal(landOf('US'), 'USA')
    assert.deepEqual(splitMbSentence('Band aus Switzerland, gegründet 2022.'), { land: 'Schweiz', text: 'Band, gegründet 2022.' })
    assert.deepEqual(splitMbSentence('Band aus London (Großbritannien), gegründet 2017.'), { land: 'Großbritannien', text: 'Band aus London, gegründet 2017.' })
    assert.deepEqual(splitMbSentence('Band aus den Niederlanden.'), { land: 'Niederlande', text: '' })
    assert.deepEqual(splitMbSentence('Musiker*in aus Xanthi.'), { land: '', text: 'Musiker*in aus Xanthi.' })
    assert.equal(splitMbSentence('Kraftklub ist eine Band.'), null)
    assert.deepEqual(variants('Bonez MC & RAF Camora'), ['Bonez MC'])
    assert.deepEqual(variants('Jamaram: Welcome to Arunga'), ['Jamaram'])
    assert.deepEqual(variants('INGESTED 20th Anniversary EU/UK Tour 2027 with special guests: Psycroptic'), ['INGESTED'])
    assert.deepEqual(variants('Paulwetz verschoben auf den 05.12.2027'), ['Paulwetz'])
    assert.deepEqual(variants('Kraftklub'), [])
    assert.deepEqual(variants('VERSCHOBEN: Omah Lay'), ['Omah Lay'])
    assert.equal(mbSentence({ type: 'Person' }), '')
    assert.equal(spotifyArtistUrl('4k5sW5EIvtOpqbhLb8haQE'), 'https://open.spotify.com/artist/4k5sW5EIvtOpqbhLb8haQE')
    assert.equal(spotifyArtistUrl('https://open.spotify.com/artist/4k5sW5EIvtOpqbhLb8haQE'), 'https://open.spotify.com/artist/4k5sW5EIvtOpqbhLb8haQE')
    assert.equal(spotifyArtistUrl('https://open.spotify.com/album/4k5sW5EIvtOpqbhLb8haQE'), '')
    assert.equal(lastfmGenre([{ name: 'german', count: 100 }, { name: 'indie', count: 98 }, { name: 'seen live', count: 50 }, { name: 'rock', count: 44 }, { name: 'Cologne', count: 30 }, { name: 'deutsch rock', count: 13 }, { name: 'emo', count: 5 }]), 'Indie · Rock · Deutsch Rock')
    assert.equal(lastfmGenre([{ name: 'Horn', count: 100 }, { name: 'Rock im Park 2025', count: 90 }, { name: 'Die Anderen Bands', count: 80 }, { name: 'metalcore', count: 70 }, { name: 'r&b', count: 60 }]), 'Metalcore · R&B')
    assert.equal(fixGenre('metalcore · Metalcore · post-punk · edm'), 'Metalcore · Post-Punk · EDM')
    assert.equal(fixGenre('musik für kinder · drum and bass · aor'), 'Musik für Kinder · Drum and Bass · AOR')
    assert.equal(lastfmGenre([{ name: 'austrian', count: 100 }]), '')
    assert.equal(lastfmGenre([{ name: 'Southern Gothic', count: 100 }, { name: 'Bavarian', count: 60 }, { name: 'Bayern', count: 50 }, { name: 'Finland', count: 40 }, { name: 'folk', count: 30 }]), 'Southern Gothic · Folk')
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
  } else if (cmd === 'upgrade') {   // einmalig: Land aus den alten MusicBrainz-Sätzen in das Feld land ziehen (Flag v=3)
    const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))
    let i = 0
    for (const c of Object.values(cache)) if (c.info && c.v !== 3) {
      const sp = !c.info.wiki && splitMbSentence(c.info.text)
      if (sp) { c.info.text = sp.text; c.info.land = c.info.land || sp.land }
      c.v = 3; i++
    }
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache))
    console.log('Umgestellt:', i)
  } else if (cmd === 'spotify') {   // einmalig: Spotify-Profil für vorhandene Treffer nachtragen (Flag s)
    const file = fileURLToPath(new URL('../public/events.json', import.meta.url))
    const orig = new Map(JSON.parse(fs.readFileSync(file, 'utf8')).map(mainAct).filter(Boolean).map(n => [n.toLowerCase(), n]))
    let found = 0, i = 0
    const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))
    for (const [k, c] of Object.entries(cache)) if (c.info && !c.s && orig.has(k)) {
      try {
        let sp = (await wdFacts(c.info.wiki)).spotify
        if (!sp) { const r = await findArtist(orig.get(k)); if (r && r.wiki === c.info.wiki) sp = r.spotify }   // nur derselbe Artist
        c.info.spotify = sp || ''; c.s = 1; if (sp) found++
      } catch (err) { console.log(k, err.message) }
      if (++i % 25 === 0) { fs.writeFileSync(CACHE_FILE, JSON.stringify(cache)); console.log(i, found) }
    }
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache))
    console.log('Spotify:', found, 'von', i)
  } else if (cmd === 'misses') {   // bisherige Fehlschläge mit Varianten + Last.fm nachprüfen (Flag m)
    const file = fileURLToPath(new URL('../public/events.json', import.meta.url))
    const orig = new Map(JSON.parse(fs.readFileSync(file, 'utf8')).map(mainAct).filter(Boolean).map(n => [n.toLowerCase(), n]))
    const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))
    let hits = 0, i = 0
    for (const [k, c] of Object.entries(cache)) if (!c.info && !c.m && orig.has(k)) {
      try {
        c.info = await enrich(orig.get(k), await findArtist(orig.get(k), true)); c.m = 1
        if (c.info) { hits++; console.log(orig.get(k), '->', c.info.genre, '|', c.info.land, '|', c.info.text.slice(0, 70)) }
      } catch (err) { console.log(k, err.message) }
      if (++i % 25 === 0) fs.writeFileSync(CACHE_FILE, JSON.stringify(cache))
    }
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache))
    console.log('Nachprüfung:', hits, 'neue Treffer von', i)
  } else if (cmd === 'fill') {
    const file = fileURLToPath(new URL('../public/events.json', import.meta.url))
    await addBandInfo(JSON.parse(fs.readFileSync(file, 'utf8')), Number(n) || 100)
  }
}
