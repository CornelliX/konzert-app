import * as cheerio from 'cheerio'
// .env laden
import { readFileSync, existsSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
const __dirname2 = dirname(fileURLToPath(import.meta.url))
const envPath = join(__dirname2, '.env')
if (existsSync(envPath)) {
  readFileSync(envPath, 'utf8').split('\n').forEach(line => {
    const eq = line.indexOf('=')
    if (eq > 0) process.env[line.slice(0,eq).trim()] = line.slice(eq+1).trim()
  })
}
import ICAL from 'ical.js'
import { stripEdgeEmoji } from '../src/artists.js'
import { addBandInfo } from './bandinfo.js'
import fs from 'fs'
import path from 'path'
// Ziel-Venue aus Verlegungs-Hinweisen ("Die Show wird aus dem Hole44 in das Mikropol verlegt!",
// "vom Huxleys ins Hole verlegt", "in das Huxleys HOCHVERLEGT", "RUNTERVERLEGT INS COLUMBIA THEATER.")
// als locationId. Unbekanntes Ziel oder reine Terminverschiebung ("auf dem 24.10.27 verlegt",
// "in den Sommer verlegt") -> null.
const relocationVenues = [
  [/\bhole\b|\bhole\s*44\b/i, 34], [/\bmikropol\b/i, 28], [/\bmetropol\b/i, 30], [/\bhuxleys\b/i, 31], [/\bcolumbiahalle\b/i, 32],
  [/\bcolumbia\s*theater\b/i, 10], [/\bkesselhaus\b/i, 29], [/\bastra\b/i, 5], [/\bfestsaal\b/i, 3], [/\blido\b/i, 1],
  [/\bso\s*36\b/i, 2], [/\bmax.schmeling/i, 54], [/\buber\s*eats\b/i, 33], [/\buber\s*arena\b/i, 57],
  [/\btempodrom\b/i, 25], [/\bbi\s*nuu\b/i, 27], [/\bbadehaus\b/i, 35], [/\bfrannz\b/i, 6], [/\bprivatclub\b/i, 4], [/\bgretchen\b/i, 22],
]
function relocationTarget(text) {
  const m = text.match(/(?:ins|in\s+(?:das|die|den))\s+(.{2,40}?)\s*(?:hoch|runter)?verlegt/i) ||
    text.match(/verlegt!?\s+(?:ins|in\s+(?:das|die|den))\s+(.{2,40}?)(?:[.!,;]|$)/i)
  return m ? relocationVenues.find(([re]) => re.test(m[1]))?.[1] ?? null : null
}

// stripEdgeEmoji: Emojis am Namensrand weg. Die Event-ID bleibt davon unberührt (stableId
// normalisiert auf [a-z0-9]), Merkliste/"dabei" verlieren also keine Events.

function detectType(title, description = '') {
  const t = (title + ' ' + description).toLowerCase()
  const sonstigeKeywords = [
    'convention', 'workshop', 'ausstellung', 'exhibition', 'flohmarkt',
    'markt', 'lesung', 'vortrag', 'führung', 'theater', 'film',
    'comedy', 'kabarett', 'quiz', 'tag der', 'messe', 'kunstmarkt',
    'druckkunst', 'tattoo', 'vernissage', 'finissage', 'open day',
    'circus', 'zirkus', 'wargaming', 'weihnachtsspiel'
  ]
  const partyKeywords = [
    'party', 'club night', 'clubnight', 'dj set', 'dj-set', 'rave',
    'techno', 'house night', 'disco', 'dancehall', 'club event'
  ]
  // "Konzert" im Titel ist eindeutig ("Weihnachtskonzert", "Benefiz Konzert"), auch wenn "Salsa" o. Ä. dabeisteht
  if (/konzert/i.test(title)) return 'konzert'
  // "kino" nur am Wortanfang: sonst wird der Sänger "Alkinoos Ioannidis" zur Sonstiges-Veranstaltung
  if (/\bkino/.test(t)) return 'sonstige'
  // Varieté-Shows sind Sonstiges, außer der Titel weist erkennbar auf eine Band hin ("Varieté Band live")
  if (/vari[eé]t[eé]/.test(t) && !/\b(live|band|orchester|feat\.?|tour)\b/.test(t)) return 'sonstige'
  // Bewusst Teilstring-Abgleich: deutsche Komposita ("Neujahrsflohmarkt", "Indieparty", "Filmquiz")
  // sind die Regel. Nur "rave" braucht eine Wortgrenze, sonst werden "Travelling Wilburys",
  // "Graveyard" oder "Brave Rival" zur Party.
  if (sonstigeKeywords.some(k => t.includes(k))) return 'sonstige'
  if (/\brave(s|rs)?\b/.test(t) || partyKeywords.some(k => k !== 'rave' && t.includes(k))) return 'party'
  return 'konzert'
}

// ─── Hilfsfunktionen ────────────────────────────────────────────────────────

// Manche Venue-Seiten/-APIs legen einen Support-Act in ein separates Subtitle/Untertitel-Feld
// statt in den Haupttitel - das Feld ist aber meist zweckentfremdet (oft Tour-Name/Teaser-Text
// statt Lineup-Info), daher wird nur bei eindeutiger "Support:"/"Special Guest:"-Markierung
// etwas herausgezogen; alles andere bleibt unangetastet statt geraten zu werden.
function extractSupportAddendum(text) {
  const m = String(text || '').match(/(?:support|special\s+guests?):?\s*(.+)$/i)
  return m ? m[1].trim() : null
}

function slugify(str) {
  return str.toLowerCase()
    .replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/ß/g,'ss')
    .replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')
}

function parseGermanDate(str) {
  if (!str) return null
  const months = { jan:0,feb:1,mär:2,mar:2,apr:3,mai:4,jun:5,jul:6,aug:7,sep:8,okt:9,nov:10,dez:11 }
  str = str.toLowerCase().trim()
  // Format: "15.03.2026" oder "15. März 2026" oder "Sa, 15.03."
  const iso = str.match(/(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const dot = str.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/)
  if (dot) return `${dot[3]}-${dot[2].padStart(2,'0')}-${dot[1].padStart(2,'0')}`
  const dot2 = str.match(/(\d{1,2})\.(\d{1,2})\.(\d{2})/)
  if (dot2) return `20${dot2[3]}-${dot2[2].padStart(2,'0')}-${dot2[1].padStart(2,'0')}`
  for (const [mon, num] of Object.entries(months)) {
    const r = str.match(new RegExp(`(\\d{1,2})\\.?\\s*${mon}\\w*\\s*(\\d{4})`))
    if (r) return `${r[2]}-${String(num+1).padStart(2,'0')}-${r[1].padStart(2,'0')}`
  }
  return null
}

// Kürzt an der letzten Wortgrenze vor `max`; lastIndexOf liefert -1 (truthy) ohne Leerzeichen,
// dann hart bei `max` schneiden statt slice(0, -1)
function cutAtWord(str, max) {
  if (str.length <= max) return str
  const cut = str.lastIndexOf(' ', max)
  return str.slice(0, cut > 0 ? cut : max).trim()
}

// "&amp;" & Co. aus RSS-/HTML-Texten auflösen (die Frontend-Ausgabe escaped danach selbst)
function decodeEntities(str) {
  return cheerio.load(str, null, false).text()
}

function parseTime(str) {
  if (!str) return '20:00'
  const m = str.match(/(\d{1,2}):(\d{2})/)
  return m ? `${m[1].padStart(2,'0')}:${m[2]}` : '20:00'
}

function today() {
  return new Date().toISOString().split('T')[0]
}

// ─── Scraper pro Location ────────────────────────────────────────────────────

async function scrapeConne() {
  console.log('📡 Conne Island (RSS)...')
  let browser
  const events = []
  try {
    // conne-island.de sitzt seit Kurzem hinter Anubis (Proof-of-Work-Bot-Schutz) - ein
    // simpler fetch() bekommt dadurch statt des Feeds nur noch die JS-Challenge-Seite
    // zurück ("Making sure you're not a bot!"), wodurch der Scraper 0 Events fand. Ein
    // echter Browser löst die (bewusst leichte) Challenge automatisch; die dabei gesetzten
    // Auth-Cookies reichen danach für einen normalen fetch() auf den echten Feed-Text.
    const puppeteer = await import('puppeteer')
    browser = await puppeteer.default.launch({ headless: true, args: ['--no-sandbox'] })
    const page = await browser.newPage()
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
    await page.goto('https://conne-island.de/rss.xml', { waitUntil: 'networkidle2', timeout: 30000 })
    await new Promise(r => setTimeout(r, 4000))
    const cookies = await page.cookies()
    await browser.close()
    browser = null

    const cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join('; ')
    const res = await fetch('https://conne-island.de/rss.xml', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)', 'Cookie': cookieHeader }
    })
    const text = await res.text()

    // Items aus RSS extrahieren
    const items = text.split('<item>')
    items.shift() // erstes Element ist der Channel-Header

    for (const item of items) {
      // Titel und Datum aus "<title>26.02.2026: BANDNAME</title>"
      const titleMatch = item.match(/<title>([^<]+)<\/title>/)
      if (!titleMatch) continue
      const rawTitle = titleMatch[1].trim()

      // Datum vom Anfang des Titels trennen
      const dateMatch = rawTitle.match(/^(\d{2})\.(\d{2})\.(\d{4}):\s*(.+)$/)
      if (!dateMatch) continue
      const date = `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`
      const title = decodeEntities(dateMatch[4]).trim()

      if (date < today()) continue

      // Uhrzeit aus der Beschreibung
      const descMatch = item.match(/<description>([\s\S]*?)<\/description>/)
      const descRaw = descMatch ? descMatch[1] : ''
      let desc = descRaw
        .replace(/&lt;br&gt;/gi, ' ')
        .replace(/&lt;[^&]+&gt;/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim()
      if (desc.length > 120) desc = cutAtWord(desc, 120) + '…'

      const timeMatch = descRaw.match(/(\d{2}:\d{2})\s*Uhr/)
      const time = timeMatch ? timeMatch[1] : '20:00'

      // Genre erkennen für Party vs Konzert
      const genreMatch = descRaw.match(/\[([^\]]+)\]/)
      const genre = genreMatch ? genreMatch[1].toLowerCase() : ''
      const type = genre.includes('party') || genre.includes('club') || /\bdjs?\b/.test(genre) ? 'party' : 'konzert'

      // Ticket-URL
      const linkMatch = item.match(/<link>([^<]+)<\/link>/)
      const ticketUrl = linkMatch ? linkMatch[1].trim() : ''

      events.push({ title, date, time, locationId: 13, type, description: desc, ticketUrl, spotifyUrl: '', source: 'conne-island' })
    }

    console.log(`  ✓ ${events.length} Events`)
    return events
  } catch(e) {
    console.log(`  ✗ Fehler: ${e.message}`)
    return []
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
}

async function scrapeWerk2() {
  console.log('📡 Werk 2 Leipzig...')
  try {
    const res = await fetch('https://www.werk-2.de/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const events = []
    const currentYear = new Date().getFullYear()

    $('li').each((_, el) => {
      const tag = $(el).find('.tag').first().text().trim()
      const wochentag = $(el).find('.wochentag').first().text().trim()
      if (!tag || !wochentag) return

      const title = $(el).find('h2 a').first().text().trim()
      if (!title) return

      const kurzinfo = $(el).find('.kurzinfos p').first().text().trim()
      const timeMatch = kurzinfo.match(/(\d{1,2}:\d{2})\s*Uhr/)
      const time = timeMatch ? timeMatch[1].padStart(5, '0') : '20:00'

      const genre = $(el).find('.typen').first().text().trim()
      const type = genre.toLowerCase().includes('party') || /\bdjs?\b/.test(genre.toLowerCase()) ? 'party' : 'konzert'

      // Datum aus dem Link extrahieren z.B. /programm/2026-03-04_sampagne
      const link = $(el).find('h2 a').first().attr('href') || ''
      const dateFromLink = link.match(/(\d{4}-\d{2}-\d{2})/)
      let date = dateFromLink ? dateFromLink[1] : null

      if (!date) return
      if (date < today()) return

      // Manche Events haben (noch) keinen Ticket-Button - dann auf die Event-Detailseite verlinken
      const rawTicketUrl = $(el).find('.btn_tickets a').first().attr('href') || link
      const ticketUrl = rawTicketUrl.startsWith('http') ? rawTicketUrl : (rawTicketUrl ? 'https://www.werk-2.de' + rawTicketUrl : 'https://www.werk-2.de/')

      events.push({
        title, date, time,
        locationId: 14,
        type,
        description: genre,
        ticketUrl,
        spotifyUrl: '',
        source: 'werk2'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
    return events
  } catch(e) {
    console.log(`  ✗ Fehler: ${e.message}`)
    return []
  }
}

async function scrapeLido() {
  console.log('📡 Lido Berlin...')
  try {
    const res = await fetch('https://www.lido-berlin.de', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const events = []
    const seen = new Set()

    $('a[href*="/events/20"]').each((_, el) => {
      const href = $(el).attr('href') || ''
      const dateMatch = href.match(/\/events\/(\d{4}-\d{2}-\d{2})-/)
      if (!dateMatch) return
      const date = dateMatch[1]
      if (date < today()) return

      const lines = []
      $(el).find('[class*="board-line"], [class*="boad-line"]').each((_, line) => {
        const text = $(line).text().trim()
        if (text) lines.push(text)
      })
      // Zweite/weitere Board-Zeile trägt den Support-Act meist schon mit eigenem führendem
      // "+" (z.B. "HI! SPENCER" / "+ KORD") - mit Leerzeichen statt " · " verbinden, damit
      // extractArtists() später sauber auf dem bereits vorhandenen "+" splitten kann.
      const title = lines.join(' ').trim() || $(el).text().replace(/\s+/g, ' ').trim()
      if (!title) return

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      const container = $(el).closest('[class*="event"]')
      const timeText = container.find('[class*="time"]').first().text().trim()
      const timeMatch = timeText.match(/\d{2}:\d{2}/)
      const time = timeMatch ? timeMatch[0] : '20:00'

      const type = title.toLowerCase().includes('party') ||
                   title.toLowerCase().includes('nacht') ||
                   title.toLowerCase().includes('pop hits') ? 'party' : 'konzert'

      events.push({
        title, date, time,
        locationId: 1,
        type,
        description: '',
        ticketUrl: 'https://www.lido-berlin.de' + href,
        spotifyUrl: '',
        source: 'lido',
        relocatedTo: relocationTarget($(el).closest('.event-ticket').text())
      })
    })

    console.log(`  ✓ ${events.length} Events`)
    return events
  } catch(e) {
    console.log(`  ✗ Fehler: ${e.message}`)
    return []
  }
}

async function scrapeFestsaal() {
  console.log('📡 Festsaal Kreuzberg Berlin (Wagtail-API)...')
  const events = []
  try {
    // Website nutzt ein Wagtail-CMS mit öffentlich erreichbarer JSON-API (kein Puppeteer nötig)
    const res = await fetch('https://admin.festsaal-kreuzberg.de/api/v2/pages/?type=home.EventPage&fields=status,date,start,changed_date,changed_start,changed_text,new_location,ticket&limit=999&locale=de', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)', 'Accept': 'application/json' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()

    for (const it of data.items || []) {
      // Auf eine andere Location verlegte Events überspringen (finden nicht mehr im Festsaal statt)
      const changedText = it.changed_text || ''
      if (it.new_location || /findet.*\bstatt\b/i.test(changedText)) continue

      // Bei Terminverschiebung zählt das neue Datum
      const date = it.changed_date || it.date
      if (!date || date < today()) continue
      const title = (it.title || '').trim()
      if (!title) continue
      const time = (it.changed_start || it.start || '').slice(0, 5) || '20:00'
      const ticketUrl = it.ticket || (it.url ? 'https://festsaal-kreuzberg.de' + it.url : 'https://festsaal-kreuzberg.de/de/')

      events.push({
        title, date, time,
        locationId: 3,
        type: detectType(title),
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'festsaal'
      })
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Festsaal: ${e.message}`)
  }
  return events
}

async function scrapeTaeubchenthal() {
  console.log('📡 Täubchenthal Leipzig...')
  try {
    const res = await fetch('https://www.taeubchenthal.com/programm/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const events = []
    $('article, .event, .programm-item, .concert').each((_, el) => {
      const title = $(el).find('h2, h3, .title').first().text().trim()
      const dateRaw = $(el).find('time, .date, .datum').first().attr('datetime') ||
                      $(el).find('time, .date, .datum').first().text().trim()
      const timeRaw = $(el).find('.time, .uhrzeit').first().text().trim()
      const date = parseGermanDate(dateRaw)
      if (!title || !date || date < today()) return
      const type = title.toLowerCase().includes('party') ? 'party' : 'konzert'
      // Externer Ticketlink bevorzugt, sonst die Event-Detailseite (h2-Titel ist verlinkt)
      const rawTicketUrl = $(el).find('a[href*="ticket"], a[href*="eventim"], a[href*="tixforgigs"]').first().attr('href')
        || $(el).find('h2 a, h3 a, .title a').first().attr('href')
        || ''
      const ticketUrl = rawTicketUrl.startsWith('http')
        ? rawTicketUrl
        : (rawTicketUrl ? 'https://www.taeubchenthal.com/' + rawTicketUrl.replace(/^\/+/, '') : 'https://www.taeubchenthal.com/programm')
      events.push({
        title, date,
        time: parseTime(timeRaw),
        locationId: 15,
        type,
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'taeubchenthal'
      })
    })
    console.log(`  ✓ ${events.length} Events`)
    return events
  } catch(e) {
    console.log(`  ✗ Fehler: ${e.message}`)
    return []
  }
}

async function scrapeFelsenkeller() {
  console.log('📡 Felsenkeller Leipzig...')
  const events = []
  try {
    const res = await fetch('https://www.felsenkeller-leipzig.com/programm/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()

    // Struktur: div.em-event-list-item → div.event-meta (Datum) + p.event-name (Titel)
    $('div.em-event-list-item').each((_, el) => {
      const title = $(el).find('p.event-name').first().text().trim()
      if (!title || title.length < 2) return
      if (/verschoben|abgesagt/i.test(title)) return

      // Datum aus div.event-meta: "VENUE DD.MM. | Mi. | HH:MM | ..."
      const metaText = $(el).find('div.event-meta').first().text()
      const dateMatch = metaText.match(/(\d{2})\.(\d{2})\.\s*\|\s*\w+\.?\s*\|\s*(\d{2}):(\d{2})/)
      if (!dateMatch) return

      const day   = dateMatch[1]
      const month = dateMatch[2]
      const hour  = dateMatch[3]
      const min   = dateMatch[4]

      const now = new Date()
      const curMonth = now.getMonth() + 1
      const year = parseInt(month) < curMonth - 1
        ? now.getFullYear() + 1
        : now.getFullYear()

      const date = `${year}-${month}-${day}`
      if (date < today()) return

      // Ticket-URL: der "Tickets"-Button (a.fk-btn) des Events. Die frühere Host-Filterung war
      // invertiert und ließ nur landstreicher-konzerte.de durch, sonst fiel fast alles auf den
      // Standard-Link zurück; ein Filter ohne die Inversion würde dagegen den Reservierungslink
      // von Naumanns Gaststube (steht in jedem Block) liefern
      const ticketUrl = $(el).find('a.fk-btn').filter((_, a) => /^\s*tickets\s*$/i.test($(a).text())).first().attr('href')
        || $(el).find('a[href*="ticket"]').first().attr('href')
        || 'https://felsenkeller.ticket.io/'

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      events.push({
        title,
        date,
        time: `${hour}:${min}`,
        locationId: 16,
        type: detectType(title),
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'felsenkeller'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Felsenkeller: ${e.message}`)
  }
  return events
}

async function scrapeSO36() {
  console.log('📡 SO36 Berlin...')
  try {
    const res = await fetch('https://www.so36.com/tickets.json', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)', 'Accept': 'application/json' }
    })
    const data = await res.json()
    const events = []

    for (const p of data.products) {
      if (p.type !== 'Ticket') continue
      const date = p.valid_start_on
      if (!date || date < today()) continue

      const time = p.time_begin || p.time_open || '20:00'
      const supertitle = (p.supertitle || '').toLowerCase()
      const type = supertitle.includes('party') || supertitle.includes('event') ||
                   supertitle.includes('club') || /\bdjs?\b/.test(supertitle)
                   ? 'party' : 'konzert'
      const support = extractSupportAddendum(p.subtitle)

      events.push({
        title: support ? `${p.title} + ${support}` : p.title,
        date,
        time: time.substring(0, 5),
        locationId: 2,
        type,
        description: p.subtitle || '',
        ticketUrl: 'https://www.so36.com' + p.url,
        spotifyUrl: '',
        source: 'so36'
      })
    }

    console.log(`  ✓ ${events.length} Events`)
    return events
  } catch(e) {
    console.log(`  ✗ Fehler: ${e.message}`)
    return []
  }
}

async function scrapeUTConnewitz() {
  console.log('📡 UT Connewitz Leipzig (Puppeteer)...')
  const events = []
  let browser
  try {
    const puppeteer = await import('puppeteer')
    browser = await puppeteer.default.launch({ headless: true, args: ['--no-sandbox'] })
    const seen = new Set()

    const now = new Date()
    // Monate: aktueller + nächste 4
    const months = []
    for (let i = 0; i <= 4; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1)
      months.push({ year: d.getFullYear(), month: d.getMonth() + 1 })
    }

    for (const { year, month } of months) {
      const url = `https://utconnewitz.de/index.php?article_id=1&clang=0&month=${month}`
      const page = await browser.newPage()
      await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
      await page.goto(url, { waitUntil: 'load', timeout: 60000 })
      await new Promise(r => setTimeout(r, 2000))

      // Jedes Event steckt in div.event mit .day, .title-time (Wochentag/Uhrzeit) und
      // .title-title (Titel); der echte Ticketlink (meist tixforgigs.com) steckt im
      // versteckten Detail-Panel darunter statt über Text-Zeilenposition zu raten
      const rawEvents = await page.evaluate(() => {
        const items = document.querySelectorAll('.event')
        return Array.from(items).map(el => ({
          day: el.querySelector('.day')?.textContent?.trim() || '',
          timeText: el.querySelector('.title-time')?.textContent?.trim() || '',
          title: el.querySelector('.title-title')?.textContent?.trim() || '',
          // getAttribute statt .href: manche Ticketlinks auf der Seite haben kein "https://"
          // Präfix im HTML, wodurch das aufgelöste .href fälschlich als relativer Pfad
          // gegen utconnewitz.de aufgelöst würde
          ticketUrl: el.querySelector('a[href*="tixforgigs.com"], a[href*="eventim"], a[href*="ticket"]')?.getAttribute('href') || ''
        }))
      })
      await page.close()

      for (const { day: dayRaw, timeText, title, ticketUrl: rawTicketUrl } of rawEvents) {
        if (!title) continue
        // Kinderprogramm / Kino überspringen
        if (/kinderkino|kinderfilm|kinder/i.test(title)) continue

        const dayMatch = dayRaw.match(/(\d{1,2})/)
        // Uhrzeit als "20 Uhr", "18:30 Uhr" oder "18.30 Uhr" - Minuten optional und mit
        // Punkt oder Doppelpunkt, sonst matcht die Regex bei z.B. "19.30 Uhr" faelschlich
        // "30" statt "19" als Stunde
        const timeMatch = timeText.match(/(\d{1,2})(?:[.:](\d{2}))?\s*Uhr/)
        if (!dayMatch || !timeMatch) continue
        const day = dayMatch[1].padStart(2, '0')
        const hour = timeMatch[1].padStart(2, '0')
        const minute = timeMatch[2] || '00'

        const date = `${year}-${String(month).padStart(2,'0')}-${day}`
        if (date < today()) continue

        const key = date + title
        if (seen.has(key)) continue
        seen.add(key)

        // Manche Ticketlinks im HTML der Seite haben kein Schema (z.B. "www.tixforgigs.com/...")
        const ticketUrl = !rawTicketUrl ? 'https://utconnewitz.de/'
          : /^https?:\/\//i.test(rawTicketUrl) ? rawTicketUrl
          : 'https://' + rawTicketUrl.replace(/^\/+/, '')

        events.push({
          title, date,
          time: `${hour}:${minute}`,
          locationId: 17,
          type: detectType(title),
          description: '',
          ticketUrl,
          spotifyUrl: '',
          source: 'utconnewitz'
        })
      }
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ UT Connewitz: ${e.message}`)
  } finally {
    if (browser) await browser.close()
  }
  return events
}

async function scrapeColumbiahalle() {
  console.log('📡 Columbiahalle Berlin...')
  const events = []
  try {
    // fetch() zuerst (funktioniert auf Linux/GitHub Actions ohne SSL-Probleme)
    // Fallback: https.get mit rejectUnauthorized:false (Windows hat CRL-Problem bei diesem Zertifikat)
    let html
    try {
      const res = await fetch('https://www.columbiahalle.berlin/veranstaltungen.html', {
        headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
      })
      html = await res.text()
      console.log(`  fetch OK, ${html.length} bytes`)
    } catch (fetchErr) {
      console.log(`  fetch fehlgeschlagen (${fetchErr.message}), Fallback auf https.get...`)
      const https = await import('node:https')
      html = await new Promise((resolve, reject) => {
        const req = https.default.get({
          hostname: 'www.columbiahalle.berlin',
          path: '/veranstaltungen.html',
          headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' },
          rejectUnauthorized: false
        }, res => {
          let data = ''
          res.on('data', chunk => data += chunk)
          res.on('end', () => resolve(data))
        }).on('error', reject)
        req.setTimeout(15000, () => { req.destroy(); reject(new Error('timeout')) })
      })
      console.log(`  https.get OK, ${html.length} bytes`)
    }

    const $ = cheerio.load(html)
    const months = { Januar:1, Februar:2, März:3, April:4, Mai:5, Juni:6, Juli:7, August:8, September:9, Oktober:10, November:11, Dezember:12 }
    const seen = new Set()
    let currentMonth = 0
    let currentYear = new Date().getFullYear()

    // Monat-h1 und eventlist_event in Dokumentreihenfolge scannen
    $('h1, div.eventlist_event').each((_, el) => {
      const text = $(el).text().trim()
      if ($(el).is('h1') && /^\S+\s+\d{4}$/.test(text)) {
        const monthMatch = text.match(/^(\S+)\s+(\d{4})$/)
        if (monthMatch && months[monthMatch[1]]) {
          currentMonth = months[monthMatch[1]]
          currentYear = parseInt(monthMatch[2])
        }
        return
      }
      if (!$(el).hasClass('eventlist_event')) return
      if (!currentMonth) return

      const day = parseInt($(el).find('p.event_datum_tag').first().text().trim())
      if (!day || isNaN(day)) return

      const title = $(el).find('.event_kopf h2').first().text().trim()
      if (!title || title.length < 2) return

      const date = `${currentYear}-${String(currentMonth).padStart(2,'0')}-${String(day).padStart(2,'0')}`
      if (date < today()) return
      if (seen.has(date + title)) return
      seen.add(date + title)

      const infoText = $(el).find('div.event_info_spalte.zeit').first().text()
      const timeMatch = infoText.match(/Beginn:\s*(\d{1,2}):(\d{2})\s*Uhr/)
      const time = timeMatch ? `${String(timeMatch[1]).padStart(2,'0')}:${timeMatch[2]}` : '20:00'

      // ACHTUNG: div.event_info_spalte.calendar ist trotz der harmlos aussehenden
      // "veranstaltung/xyz.html"-URL KEIN Event-Detailseiten-Link, sondern ein
      // "Kalender-Eintrag"-Link, der eine .ics-Datei ausliefert (Content-Type:
      // text/calendar) - wurde bisher fälschlich als bevorzugte "Venue-eigene
      // Event-Seite" benutzt, wodurch der Info-Button bei jedem Columbiahalle-Event
      // statt einer Infoseite einen Kalendereintrag geöffnet hat. Die Site hat keine
      // echte Detailseite pro Event; der Ticket-Link zeigt dagegen echte Eventinfos.
      const extTicket = $(el).find('div.event_info_spalte.tickets a').first().attr('href') || ''
      const ticketUrl = extTicket || 'https://www.columbiahalle.berlin/veranstaltungen.html'

      // Banner (div.stoerer) steht nicht im Titel: "ins huxleys verlegt" -> relocatedTo,
      // "Zusammengelegt mit dem 09.11." -> Termin entfällt, der Zieltermin wird separat gelistet
      const stoerer = $(el).find('.stoerer').first().text()
      if (/zusammengelegt/i.test(stoerer)) return
      const relocatedTo = relocationTarget(stoerer)
      events.push({ title, date, time, locationId: 32, type: detectType(title), description: '', ticketUrl, spotifyUrl: '', source: 'columbiahalle', relocatedTo })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ Columbiahalle: ${e.message}`) }
  return events
}

async function scrapePrivatclub() {
  console.log('📡 Privatclub Berlin...')
  try {
    const res = await fetch('https://www.privatclub-berlin.de', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const events = []
    const months = { januar:1,februar:2,märz:3,april:4,mai:5,juni:6,juli:7,august:8,september:9,oktober:10,november:11,dezember:12 }

    $('.event_wrapper').each((_, el) => {
      const baseTitle = $(el).find('.titel').first().text().trim()
      if (!baseTitle) return
      const untertitel = $(el).find('.untertitel').first().text().trim()
      const support = extractSupportAddendum(untertitel)
      const title = support ? `${baseTitle} + ${support}` : baseTitle

      const part1 = $(el).find('.datum_part1').first().text().trim()
      const part2 = $(el).find('.datum_part2').first().text().trim().toLowerCase()
      const einlass = $(el).find('.einlass').first().text().trim()

      const dayMatch = part1.match(/(\d{1,2})\./)
      const day = dayMatch ? parseInt(dayMatch[1]) : null
      const month = months[part2]
      if (!day || !month) return

      // Die Seite nennt keine Jahreszahl und zeigt nur kommende Termine: ein Monat vor dem
      // aktuellen ist das nächste Jahr (Januar-Termine im Dezember), wie bei Kesselhaus/Frannz
      const now = new Date()
      const year = month < now.getMonth() + 1 ? now.getFullYear() + 1 : now.getFullYear()
      const date = `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`
      if (date < today()) return

      const timeMatch = einlass.match(/(\d{1,2}):(\d{2})/)
      const time = timeMatch ? `${timeMatch[1].padStart(2,'0')}:${timeMatch[2]}` : '20:00'

      // Manche Events haben (noch) keinen Ticket-Link - dann auf die Event-Detailseite verlinken
      const ticketUrl = $(el).find('a.ticketlink').first().attr('href')
        || $(el).find('a.event_header').first().attr('href')
        || 'https://www.privatclub-berlin.de'
      const genreText = $(el).find('.typ.typdesktop').first().text().trim().toLowerCase()
      const type = genreText.includes('party') || /\bdjs?\b/.test(genreText) || genreText.includes('club') ? 'party' : 'konzert'

      events.push({
        title, date, time,
        locationId: 4,
        type,
        description: untertitel,
        ticketUrl,
        spotifyUrl: '',
        source: 'privatclub'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
    return events
  } catch(e) {
    console.log(`  ✗ Fehler: ${e.message}`)
    return []
  }
}

async function scrapeAstra() {
  console.log('📡 Astra Kulturhaus Berlin...')
  try {
    const res = await fetch('https://www.astra-berlin.de', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const events = []
    const seen = new Set()

    $('[class*="event--preview"], [class*="event--teaser"]').each((_, container) => {
      const link = $(container).find('a.event__title-link').first()
      const href = link.attr('href') || ''
      const dateMatch = href.match(/\/events\/(\d{4}-\d{2}-\d{2})-/)
      if (!dateMatch) return
      const date = dateMatch[1]
      if (date < today()) return
      if (seen.has(href)) return
      seen.add(href)

      const title = link.text().trim()
      if (!title) return

      const timeValue = $(container).find('.event__time--start .event__time-value').first().text().trim()
      const timeMatch2 = timeValue.match(/\d{2}:\d{2}/)
      const time = timeMatch2 ? timeMatch2[0] : '20:00'

      events.push({
        title: title.charAt(0).toUpperCase() + title.slice(1),
        date, time,
        locationId: 5,
        type: detectType(title),
        description: '',
        ticketUrl: 'https://www.astra-berlin.de' + href,
        spotifyUrl: '',
        source: 'astra',
        relocatedTo: relocationTarget($(container).text())
      })
    })

    console.log(`  ✓ ${events.length} Events`)
    return events
  } catch(e) {
    console.log(`  ✗ Fehler: ${e.message}`)
    return []
  }
}

async function scrapeSchokoladen() {
  console.log('📡 Schokoladen Berlin...')
  const events = []
  try {
    const seen = new Set()
    for (let pg = 1; pg <= 6; pg++) {
      const url = pg === 1
        ? 'https://schokoladen.tickettoaster.de/produkte'
        : `https://schokoladen.tickettoaster.de/produkte?page=${pg}`
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
      })
      const html = await res.text()
      const $ = cheerio.load(html)
      let pageCount = 0

      // Alle Event-Links in der Liste
      $('ul li a[href*="/produkte/"]').each((_, el) => {
        const text = $(el).text().trim()
        const href = $(el).attr('href') || ''

        // Datum aus "...in Berlin am 16.03.2026" oder "...am 16.03.2026"
        const dateMatch = text.match(/am\s+(\d{2})\.(\d{2})\.(\d{4})/)
        if (!dateMatch) return

        const day = dateMatch[1]
        const month = dateMatch[2]
        const year = dateMatch[3]
        const date = `${year}-${month}-${day}`
        if (date < today()) return

        // Titel: "Tickets KÜNSTLER (genre, ort) in Berlin am DD.MM.YYYY"
        // → alles zwischen "Tickets " und " in Berlin am"
        let title = text
          .replace(/^Tickets\s+/i, '')
          .replace(/\s+in\s+Berlin\s+am\s+\d{2}\.\d{2}\.\d{4}.*$/i, '')
          // Genre/Ort in Klammern am Ende entfernen: "KÜNSTLER (psych-pop, us)" → "KÜNSTLER"
          .replace(/\s*\([^)]*\)\s*$/, '')
          .trim()

        if (!title || title.length < 2) return

        const key = date + title
        if (seen.has(key)) return
        seen.add(key)
        pageCount++

        events.push({
          title,
          date,
          time: '20:00',
          locationId: 11,
          type: detectType(title),
          description: '',
          ticketUrl: href.startsWith('http') ? href : 'https://schokoladen.tickettoaster.de' + href,
          spotifyUrl: '',
          source: 'schokoladen'
        })
      })

      if (pageCount === 0) break  // keine neuen Events auf dieser Seite
    }
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Schokoladen: ${e.message}`)
  }
  return events
}

async function scrapeHornsErben() {
  console.log('📡 Horns Erben Leipzig...')
  const events = []
  const seen = new Set()

  try {
    // Alle Seiten der Veranstaltungsliste durchgehen
    for (let page = 1; page <= 5; page++) {
      const url = page === 1
        ? 'https://horns-erben.de/veranstaltungen/liste/'
        : `https://horns-erben.de/veranstaltungen/liste/seite/${page}/`

      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
      })
      if (!res.ok) break
      const html = await res.text()
      const $ = cheerio.load(html)

      // Prüfen ob Seite Events enthält
      const eventItems = $('li').filter((_, el) => $(el).find('h4 a').length > 0)
      if (!eventItems.length) break

      eventItems.each((_, el) => {
        // Titel + URL aus h4 a
        const link = $(el).find('h4 a').first()
        const title = link.text().trim()
        const href  = link.attr('href') || 'https://horns-erben.de/veranstaltungen/'
        if (!title || title.length < 2) return

        // Datum + Zeit: "18. März / 19:30 - 22:00"
        const dateText = $(el).text()
        const dateMatch = dateText.match(/(\d{1,2})\.\s+(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+\/\s+(\d{2}):(\d{2})/)
        if (!dateMatch) return

        const monthMap = {
          'Januar':'01','Februar':'02','März':'03','April':'04','Mai':'05','Juni':'06',
          'Juli':'07','August':'08','September':'09','Oktober':'10','November':'11','Dezember':'12'
        }
        const day   = String(dateMatch[1]).padStart(2, '0')
        const month = monthMap[dateMatch[2]]
        const now   = new Date()
        const year  = parseInt(month) < now.getMonth() + 1 - 1
          ? now.getFullYear() + 1
          : now.getFullYear()
        const date  = `${year}-${month}-${day}`
        if (date < today()) return

        const time = `${dateMatch[3]}:${dateMatch[4]}`

        const key = date + title
        if (seen.has(key)) return
        seen.add(key)

        events.push({
          title,
          date,
          time,
          locationId: 19,
          type: detectType(title),
          description: '',
          ticketUrl: href,
          spotifyUrl: '',
          source: 'hornserben'
        })
      })

      // Wenn keine "Nächste Seite" vorhanden, aufhören
      if (!$('a.tribe-events-nav-next, a[rel="next"]').length) break
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Horns Erben: ${e.message}`)
  }
  return events
}

async function scrapeUrbanSpree() {
  console.log('📡 Urban Spree Berlin...')
  const events = []
  const seen = new Set()
  const months = {
    Jan:'01',Feb:'02',Mar:'03',Apr:'04',May:'05',Jun:'06',
    Jul:'07',Aug:'08',Sep:'09',Oct:'10',Nov:'11',Dec:'12'
  }
  const baseUrl = 'https://www.urbanspree.com/program/concerts/'

  // Mehrere Versuche: in CI scheiterte Seite 2 einmal mit "fetch failed", dann fehlten alle
  // Termine vor März (Seite 1 = die fernsten Termine, absteigend sortiert)
  async function fetchPage(url) {
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return await res.text()
      } catch (e) {
        if (attempt === 4) throw e
        await new Promise(r => setTimeout(r, 3000 * attempt))
      }
    }
  }

  function parsePage($) {
    const found = []
    $('a[href*="program/concerts/"]').each((_, el) => {
      const href = $(el).attr('href') || ''
      if (!href.includes('.html')) return

      const fullText = $(el).text()
      const dateMatch = fullText.match(/([A-Z][a-z]{2})\s+(\d{1,2}),\s+(\d{4})/)
      if (!dateMatch) return
      const month = months[dateMatch[1]]
      if (!month) return
      const date = `${dateMatch[3]}-${month}-${String(dateMatch[2]).padStart(2,'0')}`

      const h4 = $(el).find('h3, h4').first().text().trim()
      let title = h4
      if (!title) {
        const lines = fullText.split('\n').map(l => l.trim()).filter(Boolean)
        title = lines.find(l =>
          l !== 'Concerts' && l !== 'Events' &&
          !/^[A-Z][a-z]{2}\s+\d/.test(l) &&
          !/^\d{2}:\d{2}$/.test(l) &&
          !/^\d+[.,]\d+€/.test(l) &&
          l.length > 2
        ) || ''
      }
      if (!title || title.length < 2) return
      title = title.replace(/\s*[-–]\s*Urban\s+Spree.*$/i, '').trim()

      const timeMatch = fullText.match(/(\d{2}):(\d{2})/)
      const time = timeMatch ? `${timeMatch[1]}:${timeMatch[2]}` : '20:00'

      found.push({ href, title, date, time })
    })
    return found
  }

  try {
    // Events sind absteigend sortiert – Seiten durchgehen bis alle Events in der Vergangenheit
    let page = 1
    let done = false
    while (!done && page <= 30) {
      const url = page === 1 ? baseUrl : `${baseUrl}?page=${page}`
      const html = await fetchPage(url)
      const $ = cheerio.load(html)
      const items = parsePage($)

      if (items.length === 0) break

      let allPast = true
      for (const { href, title, date, time } of items) {
        if (date >= today()) {
          allPast = false
          const key = date + title
          if (!seen.has(key)) {
            seen.add(key)
            events.push({
              title, date, time,
              locationId: 21,
              type: detectType(title),
              description: '',
              ticketUrl: href.startsWith('http') ? href : `https://www.urbanspree.com/${href}`,
              spotifyUrl: '',
              source: 'urbanspree'
            })
          }
        }
      }
      // Sobald alle Events dieser Seite in der Vergangenheit sind, abbrechen
      if (allPast) done = true
      page++
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Urban Spree: ${e.message}`)
  }
  return events
}

async function scrapeGretchen() {
  console.log('📡 Gretchen Berlin...')
  const events = []
  try {
    const res = await fetch('https://www.gretchen-club.de/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()

    // Ein .gig-Container pro Event
    $('.gig').each((_, el) => {
      // Titel aus h2 > a im .title-Bereich
      const titleEl = $(el).find('.title h2 a')
      const title = titleEl.text().replace(/\[INFO\]/g, '').trim()
      if (!title || title.length < 2) return

      // Datum aus <strong> im .date-Span: "25.03.2026"
      const dateText = $(el).find('.date strong').text().trim()
      const dateMatch = dateText.match(/(\d{2})\.(\d{2})\.(\d{4})/)
      if (!dateMatch) return

      const date = `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`
      if (date < today()) return

      // Uhrzeit aus "Doors: HH.MM" im .date-Text
      const dateFullText = $(el).find('.date').text()
      const timeMatch = dateFullText.match(/Doors:\s*(\d{1,2})\.(\d{2})/)
        || dateFullText.match(/(\d{1,2})\.(\d{2})\s*h\b/)
      const time = timeMatch
        ? `${String(timeMatch[1]).padStart(2, '0')}:${timeMatch[2]}`
        : '20:00'

      const href = titleEl.attr('href') || ''
      const ticketUrl = href.startsWith('http')
        ? href
        : 'https://www.gretchen-club.de/' + href

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      events.push({
        title, date, time,
        locationId: 22,
        type: detectType(title),
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'gretchen'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Gretchen: ${e.message}`)
  }
  return events
}

async function scrapeSupamolly() {
  console.log('📡 Supamolly Berlin...')
  try {
    const res = await fetch('https://www.supamolly.de', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const events = []

    $('tr.event').each((_, el) => {
      const id = $(el).attr('id') || ''
      const idMatch = id.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/)
      if (!idMatch) return
      const date = `${idMatch[1]}-${idMatch[2]}-${idMatch[3]}`
      const time = `${idMatch[4]}:${idMatch[5]}`
      if (date < today()) return

      const titles = []
      $(el).find('.tit b').each((_, t) => {
        const text = $(t).clone().children().remove().end().text().trim()
        if (text) titles.push(text)
      })
      const title = titles.join(' + ')
      if (!title) return
      if (/^Programm\s+\w+\s+\d{4}$/i.test(title)) return

      const description = $(el).find('.beschr').first().text().trim()
      const ticketUrl = 'https://www.supamolly.de/index.php?programm=' + id

      events.push({
        title, date, time,
        locationId: 23,
        type: detectType(title),
        description,
        ticketUrl,
        spotifyUrl: '',
        source: 'supamolly'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
    return events
  } catch(e) {
    console.log(`  ✗ Fehler: ${e.message}`)
    return []
  }
}

async function scrapeKantine() {
  console.log('📡 Kantine am Berghain...')
  try {
    // Die gemischte /de/program/-Übersicht zeigt den Sub-Venue-Namen nicht mehr im Kartentext;
    // die dedizierte Unterseite listet ausschließlich Kantine-Termine
    const res = await fetch('https://www.berghain.berlin/de/program/kantine-am-berghain/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const events = []
    const seen = new Set()

    $('a[href*="/de/event/"]').each((_, el) => {
      const text = $(el).text()
      if (!text.toLowerCase().includes('kantine')) return

      // Datum aus Text: "Samstag 28.03.2026 tür 19:30 beginn 19:30"
      const dateMatch = text.match(/(\d{2})\.(\d{2})\.(\d{4})/)
      if (!dateMatch) return
      const date = `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`
      if (date < today()) return

      const title = $(el).find('h2, h3, h4').first().text().trim()
      if (!title) return
      if (seen.has(date + title)) return
      seen.add(date + title)

      const href = $(el).attr('href')
      const lower = title.toLowerCase()
      const type = lower.includes('party') || /\bdjs?\b/.test(lower) || lower.includes('club') ? 'party' : 'konzert'

      events.push({
        title, date,
        time: '20:00',
        locationId: 24,
        type,
        description: '',
        ticketUrl: 'https://www.berghain.berlin' + href,
        spotifyUrl: '',
        source: 'kantine'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
    return events
  } catch(e) {
    console.log(`  ✗ Fehler: ${e.message}`)
    return []
  }
}

async function scrapeTempodrom() {
  console.log('📡 Tempodrom Berlin...')
  try {
    const res = await fetch('https://www.tempodrom.de/programm-und-tickets/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const events = []
    const seen = new Set()

    $('h3').each((_, el) => {
      const title = $(el).text().trim()
      if (!title) return

      // Datum aus dem umgebenden Block lesen
      const block = $(el).closest('div, article, li, section')
      const blockText = block.text()

      // Datum suchen: "Mittwoch, 18. Mär. 2026" oder "Donnerstag, 25. Jun. 2026"
      const months = { Jan:1, Feb:2, Mär:3, Apr:4, Mai:5, Jun:6, Jul:7, Aug:8, Sep:9, Okt:10, Nov:11, Dez:12 }
      const dateMatch = blockText.match(/(\d{1,2})\.\s*(\p{L}{3})\.?\s*(\d{4})/u)
      if (!dateMatch) return
      const day = dateMatch[1]
      const month = months[dateMatch[2]]
      if (!month) return
      const year = dateMatch[3]
      const date = `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`
      if (date < today()) return

      const timeMatch = blockText.match(/Beginn:\s*(\d{1,2}):(\d{2})/)
      const time = timeMatch ? `${String(timeMatch[1]).padStart(2,'0')}:${timeMatch[2]}` : '20:00'

      if (seen.has(date + title)) return
      seen.add(date + title)

      // Der Event-Link (a.stretched-link) liegt außerhalb von block (nur .event-desc,
      // stoppt bei closest() zu früh) als Sibling im umgebenden .event-item-Container
      const eventLink = $(el).closest('.event-item').find('a.stretched-link, a[href*="/event/"]').first().attr('href') || ''
      const ticketUrl = eventLink ? 'https://www.tempodrom.de' + eventLink : 'https://www.tempodrom.de/programm-und-tickets/'

      events.push({
        title, date, time,
        locationId: 25,
        type: detectType(title),
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'tempodrom'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
    return events
  } catch(e) {
    console.log(`  ✗ Fehler: ${e.message}`)
    return []
  }
}

async function scrapeHeimathafen() {
  console.log('📡 Heimathafen Neukölln (Puppeteer)...')
  const events = []
  let browser
  try {
    const puppeteer = await import('puppeteer')
    browser = await puppeteer.default.launch({ headless: true, args: ['--no-sandbox'] })
    const page = await browser.newPage()
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
    const seen = new Set()
    const now = new Date()
    for (let i = 0; i <= 6; i++) {
      const m = new Date(now.getFullYear(), now.getMonth() + i, 1)
      await page.goto(`https://heimathafen-neukoelln.de/?syear=${m.getFullYear()}&smonth=${m.getMonth() + 1}&scat=6&sview=list`, { waitUntil: 'load', timeout: 60000 })
      // Eventgrid wird per AJAX nachgeladen; auf das Grid warten statt sofort das DOM zu lesen
      await page.waitForSelector('.eventgrid__item', { timeout: 8000 }).catch(() => {})
      const html = await page.content()
      const $ = cheerio.load(html)
      $('.eventgrid__item').each((_, el) => {
        const link = $(el).find('h4 a').first()
        const title = link.text().trim()
        const dateText = $(el).find('.eventgrid__item__start__date').text().trim()
        const timeText = $(el).find('.eventgrid__item__start__time').text().trim()
        if (!title || !dateText) return
        const dateMatch = dateText.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/)
        if (!dateMatch) return
        const date = `${dateMatch[3]}-${String(dateMatch[2]).padStart(2,'0')}-${String(dateMatch[1]).padStart(2,'0')}`
        if (date < today()) return
        if (seen.has(date + title)) return
        seen.add(date + title)
        const timeMatch = timeText.match(/(\d{1,2}):(\d{2})/)
        const time = timeMatch ? `${timeMatch[1].padStart(2,'0')}:${timeMatch[2]}` : '20:00'
        const href = link.attr('href') || ''
        const ticketUrl = href.startsWith('http') ? href : (href ? 'https://heimathafen-neukoelln.de' + href : 'https://heimathafen-neukoelln.de/')
        events.push({ title, date, time, type: detectType(title), locationId: 26, description: '', ticketUrl, spotifyUrl: '', source: 'heimathafen' })
      })
      await new Promise(r => setTimeout(r, 1000))
    }
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log('  ✗ Heimathafen:', e.message) }
  finally { if (browser) await browser.close() }
  return events
}

async function scrapeBiNuu() {
  console.log('📡 Bi Nuu Berlin...')
  const events = []
  try {
    const res = await fetch('https://binuu.de/de/events', { headers: { 'User-Agent': 'Mozilla/5.0' } })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()
    const now = new Date()

    // a.event-item ist die eigentliche Event-Karte; Datum zeigt kein Jahr ("Di 22.09."),
    // daher wie bei anderen Venues über den aktuellen Monat herleiten statt hartcodieren
    $('a.event-item').each((_, el) => {
      const title = $(el).find('.event-title').first().text().trim()
      const dateText = $(el).find('.event-date-time').first().text().trim()
      if (!title || !dateText) return
      const dateMatch = dateText.match(/(\d{1,2})\.(\d{2})\./)
      if (!dateMatch) return
      const day = dateMatch[1].padStart(2, '0')
      const month = parseInt(dateMatch[2])
      const year = month < now.getMonth() + 1 ? now.getFullYear() + 1 : now.getFullYear()
      const date = `${year}-${String(month).padStart(2, '0')}-${day}`
      if (date < today()) return

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      const href = $(el).attr('href') || ''
      const ticketUrl = href ? new URL(href, 'https://binuu.de/de/events').href : 'https://binuu.de/de/events'
      events.push({ title, date, time: '20:00', type: detectType(title), locationId: 27, description: '', ticketUrl, spotifyUrl: '', source: 'binuu' })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log('  ✗ Bi Nuu:', e.message) }
  return events
}

async function scrapeMikropol() {
  console.log('📡 Mikropol Berlin (Puppeteer)...')
  const events = []
  let browser
  try {
    const puppeteer = await import('puppeteer')
    browser = await puppeteer.default.launch({ headless: true, args: ['--no-sandbox'] })
    const page = await browser.newPage()
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
    await page.goto('https://mikropol-berlin.de/events/', { waitUntil: 'load', timeout: 60000 })
    const html = await page.content()
    const $ = cheerio.load(html)
    $('.em-events-list a.event').each((_, el) => {
      const title = $(el).find('.eventname').text().trim()
      const dateText = $(el).find('.date').text().trim()
      const timeText = $(el).find('.start span').text().trim()
      if (!title || !dateText) return
      const dateMatch = dateText.match(/(\d{1,2})\.(\d{2})\.(\d{4})/)
      if (!dateMatch) return
      const date = `${dateMatch[3]}-${String(dateMatch[2]).padStart(2,'0')}-${String(dateMatch[1]).padStart(2,'0')}`
      const timeMatch = timeText.match(/(\d{1,2}):(\d{2})/)
      const time = timeMatch ? `${timeMatch[1].padStart(2,'0')}:${timeMatch[2]}` : '20:00'
      const href = $(el).attr('href') || ''
      const ticketUrl = href.startsWith('http') ? href : (href ? 'https://mikropol-berlin.de' + href : 'https://mikropol-berlin.de/events/')
      events.push({ title, date, time, type: detectType(title), locationId: 28, description: '', ticketUrl, spotifyUrl: '', source: 'mikropol' })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log('  ✗ Mikropol:', e.message) }
  finally { if (browser) await browser.close() }
  return events
}

async function scrapeFrannz() {
  console.log('📡 Frannz Club Berlin...')
  const events = []
  let browser
  try {
    const puppeteer = await import('puppeteer')
    browser = await puppeteer.default.launch({ headless: true, args: ['--no-sandbox'] })
    const page = await browser.newPage()
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36')
    await page.goto('https://frannz.eu/', { waitUntil: 'load', timeout: 60000 })
    // Fester 2s-Wait reicht lokal, ist aber unter GitHub Actions (mehrere Puppeteer-Instanzen
    // laufen dort gleichzeitig, CPU/Netz langsamer) zu knapp und liefert dann 0 Events -
    // stattdessen auf das tatsächliche Erscheinen der Event-Liste warten
    await page.waitForSelector('h2.event-title', { timeout: 15000 }).catch(() => {})

    const monthMap = {
      'Januar': '01', 'Februar': '02', 'März': '03', 'April': '04', 'Mai': '05', 'Juni': '06',
      'Juli': '07', 'August': '08', 'September': '09', 'Oktober': '10', 'November': '11', 'Dezember': '12'
    }

    const extracted = await page.evaluate(() =>
      [...document.querySelectorAll('h2.event-title')].map(el => {
        const rowWrap = el.closest('.row-wrap')
        if (!rowWrap) return null
        const day = rowWrap.querySelector('.event-day')?.textContent?.trim() || ''
        const monthName = rowWrap.querySelector('.event-month')?.textContent?.trim() || ''
        const time = rowWrap.querySelector('.event-start strong')?.textContent?.trim() || ''
        const article = el.closest('article')
        const ticketUrl = article?.querySelector(
          'a[href*="eventim"], a[href*="ticketmaster"], a[href*="copilot"]'
        )?.href || 'https://frannz.eu/'
        return { title: el.textContent.trim(), day, monthName, time, ticketUrl }
      }).filter(Boolean)
    )

    const seen = new Set()
    const now = new Date()

    for (const { title, day, monthName, time, ticketUrl } of extracted) {
      if (!title || !day || !monthName) continue
      if (/fällt aus|verlegt|verschoben/i.test(title)) continue
      const month = monthMap[monthName]
      if (!month) continue
      let year = now.getFullYear()
      if (parseInt(month) < now.getMonth() + 1) year++
      const date = `${year}-${month}-${day.padStart(2, '0')}`
      if (date < today()) continue
      const key = date + title
      if (seen.has(key)) continue
      seen.add(key)
      events.push({
        title, date,
        time: time || '20:00',
        locationId: 6,
        type: detectType(title),
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'frannz'
      })
    }
    console.log(`  ✓ ${events.length} Events`)
  } catch (e) {
    console.log(`  ✗ Frannz: ${e.message}`)
  } finally {
    if (browser) await browser.close()
  }
  return events
}

async function scrapeMonarch() {
  console.log('📡 Monarch Berlin...')
  const events = []
  try {
    const res = await fetch('https://kottimonarch.de/programm.php', { headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' } })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()
    const allBold = $('b, strong').toArray()
    for (let i = 0; i < allBold.length; i++) {
      const text = $(allBold[i]).text().trim()
      const dateMatch = text.match(/(\w+)\s+(\d{1,2})\/(\d{1,2})\/(\d{4})-(\d{2}):(\d{2})/)
      if (!dateMatch) continue
      const date = `${dateMatch[4]}-${String(dateMatch[3]).padStart(2,'0')}-${String(dateMatch[2]).padStart(2,'0')}`
      const time = `${dateMatch[5]}:${dateMatch[6]}`
      if (date < today()) continue
      // Titel steht im nächsten b/strong Element
      const nextBold = allBold[i + 1]
      if (!nextBold) continue
      const title = $(nextBold).text().replace(/\(KONZERT\)|\(PARTY\)/gi, '').trim()
      if (!title || seen.has(date + title)) continue
      seen.add(date + title)
      const ticketLink = $(allBold[i]).parent().find('a').first().attr('href') || ''
      const lower = title.toLowerCase()
      const type = lower.includes('party') || /\bdjs?\b/.test(lower) || lower.includes('night') ? 'party' : 'konzert'
      events.push({ title, date, time, type, locationId: 7, source: 'monarch', ticketUrl: ticketLink, spotifyUrl: '' })
    }
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ Monarch: ${e.message}`) }
  return events
}

async function scrapeMadameClaude() {
  console.log('📡 Madame Claude Berlin...')
  const events = []
  try {
    const res = await fetch('https://madameclaude.de/events/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()

    // Jedes Event: <h4> mit Text "15/03 Sun - Titel" innerhalb eines <a>
    $('h4').each((_, el) => {
      const text = $(el).text().trim()

      // Format: "15/03 Sun - Open Mic L. J. Fox"
      const match = text.match(/^(\d{2})\/(\d{2})\s+\w+\s+-\s+(.+)$/)
      if (!match) return

      const day = match[1]
      const month = match[2]
      const title = match[3].trim()

      // Jahr bestimmen
      const now = new Date()
      const curMonth = now.getMonth() + 1
      const year = parseInt(month) < curMonth ? now.getFullYear() + 1 : now.getFullYear()
      const date = `${year}-${month}-${day}`

      if (date < today()) return

      // Ticket-URL: href des übergeordneten <a>
      const link = $(el).closest('a').attr('href') || 'https://madameclaude.de/events/'

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      events.push({
        title,
        date,
        time: '20:00',
        locationId: 12,
        type: detectType(title),
        description: '',
        ticketUrl: link,
        spotifyUrl: '',
        source: 'madameclaude'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Madame Claude: ${e.message}`)
  }
  return events
}

async function scrapeInselBerlin() {
  console.log('📡 Kulturhaus Insel Berlin...')
  const events = []
  try {
    const res = await fetch('https://www.inselberlin.de/page-data/sq/d/3497155224.json', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const data = await res.json()
    const seen = new Set()

    for (const { node } of data.data.allDatoCmsEvent.edges) {
      const { name, time, wholeDay, description = '' } = node
      if (!name || !time) continue

      const date = time.slice(0, 10)
      if (date < today()) continue

      const timeStr = wholeDay ? '20:00' : time.slice(11, 16)

      const ticketUrl = 'https://www.inselberlin.de/'

      const key = date + '|' + name
      if (seen.has(key)) continue
      seen.add(key)

      events.push({
        title: name,
        date,
        time: timeStr,
        locationId: 52,
        type: detectType(name),
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'inselberlin'
      })
    }
    console.log(`  ✓ ${events.length} Events`)
  } catch (e) {
    console.log(`  ✗ Insel Berlin: ${e.message}`)
  }
  return events
}

async function scrapeIlsesErika() {
  console.log('📡 Ilses Erika Leipzig...')
  const events = []
  const seen = new Set()

  // Aktuelle + nächste 3 Monate scrapen
  const now = new Date()
  const months = []
  for (let i = 0; i < 4; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    months.push(`${y}${m}`)
  }

  for (const month of months) {
    try {
      const res = await fetch(`https://www.ilseserika.de/monatsuebersicht.html?month=${month}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
      })
      const html = await res.text()
      const $ = cheerio.load(html)

      // Alle Datum-Zeilen finden: "DD.MM.YYYY // HH:MM Uhr"
      // Diese stehen als plain text nodes direkt im content-Bereich
      const bodyText = $.html()

      // Splits am Datum-Pattern
      const blocks = bodyText.split(/(?=\d{2}\.\d{2}\.\d{4}\s*\/\/\s*\d{2}:\d{2}\s*Uhr)/)

      for (const block of blocks) {
        const dateMatch = block.match(/(\d{2})\.(\d{2})\.(\d{4})\s*\/\/\s*(\d{2}):(\d{2})\s*Uhr/)
        if (!dateMatch) continue

        const day   = dateMatch[1]
        const mon   = dateMatch[2]
        const year  = dateMatch[3]
        const hour  = dateMatch[4]
        const min   = dateMatch[5]
        const date  = `${year}-${mon}-${day}`
        if (date < today()) continue

        // Titel aus h2-Tag im Block
        const blockHtml = block.substring(0, 2000) // nur Anfang des Blocks
        const $block = cheerio.load(blockHtml)
        const h2Link = $block('h2 a').first()
        const title = h2Link.text().trim()
        const href  = h2Link.attr('href') || ''

        if (!title || title.length < 2) continue

        const time = `${hour}:${min}`
        const ticketUrl = href.startsWith('http')
          ? href
          : href
            ? 'https://www.ilseserika.de/' + href.replace(/^\//, '')
            : 'https://www.ilseserika.de/termine-63.html'

        const key = date + title
        if (seen.has(key)) continue
        seen.add(key)

        events.push({
          title,
          date,
          time,
          locationId: 20, // Ilses Erika Leipzig
          type: detectType(title),
          description: '',
          ticketUrl,
          spotifyUrl: '',
          source: 'ilseserika'
        })
      }
    } catch(e) {
      console.log(`  ✗ Ilses Erika (${month}): ${e.message}`)
    }
  }

  console.log(`  ✓ ${events.length} Events`)
  return events
}

async function scrapeKesselhaus() {
  console.log('📡 Kesselhaus Berlin (Puppeteer)...')
  const events = []
  let browser
  try {
    const puppeteer = await import('puppeteer')
    browser = await puppeteer.default.launch({ headless: true, args: ['--no-sandbox'] })
    const page = await browser.newPage()
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
    await page.goto('https://www.kesselhaus.net/de/calendar', { waitUntil: 'load', timeout: 60000 })
    await new Promise(r => setTimeout(r, 3000))

    // Lazy-loaded events per Scroll nachladen
    let prevCount = 0
    for (let i = 0; i < 20; i++) {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await new Promise(r => setTimeout(r, 2000))
      const count = await page.evaluate(() => document.querySelectorAll('a[href*="/de/calendar/-"]').length)
      if (count === prevCount) break
      prevCount = count
    }

    // Angular-App liefert feste CSS-Klassen pro Feld (.title, .pretitle für Tour-Namen wie
    // "Elsewhere, Always Album Tour Europe", .label für Status wie "Abgesagt") - direkt darüber
    // statt über die Reihenfolge der Text-Zeilen zu raten, was sich nicht zuverlässig von
    // echten Künstlernamen unterscheiden ließ (zu viele Tour-Titel-Formulierungen)
    const rawEvents = await page.evaluate(() => {
      const links = document.querySelectorAll('a[href*="/de/calendar/-"]')
      return Array.from(links).map(link => {
        const q = (sel) => link.querySelector(sel)?.textContent?.trim() || ''
        return {
          href: link.getAttribute('href') || '',
          day: q('.day-number'),
          month: q('.day-month'),
          time: q('.day-time'),
          title: q('.title'),
          label: q('.label'),
          category: q('.category')
        }
      })
    })
    await browser.close()
    browser = null

    const seen = new Set()
    const monthMap = {
      'Januar':'01','Februar':'02','März':'03','April':'04','Mai':'05','Juni':'06',
      'Juli':'07','August':'08','September':'09','Oktober':'10','November':'11','Dezember':'12'
    }

    const now = new Date()
    for (const { href, day, month: monthName, time: timeText, title: rawTitle, label, category } of rawEvents) {
      const title = rawTitle.replace(/\s+/g, ' ').trim()
      if (!title) continue
      // Abgesagte Events nicht anzeigen
      if (/abgesagt/i.test(label)) continue

      const month = monthMap[monthName]
      if (!day || !month || isNaN(parseInt(day))) continue

      const monthNum = parseInt(month)
      const year = monthNum < now.getMonth() + 1
        ? now.getFullYear() + 1
        : now.getFullYear()

      const date = `${year}-${month}-${String(parseInt(day)).padStart(2,'0')}`
      if (date < today()) continue

      const timeMatch = timeText.match(/(\d{1,2}):(\d{2})/)
      const time = timeMatch ? `${timeMatch[1].padStart(2,'0')}:${timeMatch[2]}` : '20:00'

      const key = date + title
      if (seen.has(key)) continue
      seen.add(key)

      const ticketUrl = href.startsWith('http') ? href : 'https://www.kesselhaus.net' + href
      // Kategorie von der Seite hat Vorrang vor Titel-Raten (detectType), z.B. "GrooveJet 003 –
      // Next Flight" steht dort unter "Party", ohne dass "Party" im Titel selbst vorkommt
      const type = category.toLowerCase() === 'party' ? 'party' : detectType(title)
      events.push({
        title, date, time,
        locationId: 29,
        type,
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'kesselhaus'
      })
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Kesselhaus: ${e.message}`)
  } finally {
    if (browser) await browser.close()
  }
  return events
}

async function scrapeMetropol() {
  console.log('📡 Metropol Berlin...')
  const events = []
  try {
    const res = await fetch('https://metropol-berlin.de/events', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const months = { Januar:1, Februar:2, März:3, April:4, Apr:4, Mai:5, Juni:6, Juli:7, August:8, Sep:9, September:9, Oktober:10, Okt:10, Nov:11, November:11, Dez:12, Dezember:12 }
    const seen = new Set()

    $('li').each((_, el) => {
      const text = $(el).text().trim()
      // Format: "18/ März 2026 20:00"
      // \p{L} statt \w: \w trifft keine Umlaute, "März" fiel sonst komplett heraus
      const dateMatch = text.match(/(\d{1,2})\s*\/\s*(\p{L}+\.?)\s+(\d{4})\s+(\d{1,2}):(\d{2})/u)
      if (!dateMatch) return
      const monthKey = dateMatch[2].replace('.','')
      const month = months[monthKey]
      if (!month) return
      const date = `${dateMatch[3]}-${String(month).padStart(2,'0')}-${String(dateMatch[1]).padStart(2,'0')}`
      if (date < today()) return
      const time = `${String(dateMatch[4]).padStart(2,'0')}:${dateMatch[5]}`
      const title = $(el).find('h2').first().text().trim()
      if (!title || seen.has(date + title)) return
      seen.add(date + title)
      const href = $(el).find('a[href*="/event/"]').first().attr('href') || ''
      // Kategorie von der Seite hat Vorrang vor Titel-Raten (detectType) - vorher hier ein
      // doppelter "type"-Objektschlüssel, wodurch die Kategorie-Auswertung nie ankam
      const cat = $(el).find('a[href*="/categories/"]').first().text().trim().toLowerCase()
      const type = cat === 'party' ? 'party' : cat === 'ceremony' ? 'sonstige' : detectType(title)
      events.push({ title, date, time, type, locationId: 30, source: 'metropol', ticketUrl: href, spotifyUrl: '', relocatedTo: relocationTarget(text) })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ Metropol: ${e.message}`) }
  return events
}

async function scrapeHuxleys() {
  console.log('📡 Huxleys Neue Welt Berlin...')
  const events = []
  try {
    const res = await fetch('https://huxleysneuewelt.de/events', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()

    // Jedes Event: li mit a[href*="/event/YYYY-MM-DD-"]
    $('li').each((_, el) => {
      const link = $(el).find('a[href*="/event/"]').first()
      if (!link.length) return

      const href = link.attr('href') || ''

      // Datum direkt aus URL: /event/2026-08-02-thievery-corporation
      const urlMatch = href.match(/\/event\/(\d{4})-(\d{2})-(\d{2})-/)
      if (!urlMatch) return

      const date = `${urlMatch[1]}-${urlMatch[2]}-${urlMatch[3]}`
      if (date < today()) return

      // Zeit aus "Beginn: 20:00"
      const text = $(el).text()
      const timeMatch = text.match(/Beginn:\s*(\d{2}):(\d{2})/)
      const time = timeMatch ? `${timeMatch[1]}:${timeMatch[2]}` : '20:00'

      // Titel: letzter Textblock im Link (nach Tag und Monat)
      const lines = link.text().trim().split('\n').map(l => l.trim()).filter(Boolean)
      // Format: ["17März", "Beginn: 20:00 | Einlass: 19:00", "257ers"]
      // oder: ["17", "März", "Beginn...", "TITEL"]
      // Titel = letzte Zeile die kein Datum/Zeit/Hinweis ist
      const skipPatterns = [/^\d+/, /^Beginn/, /^Einlass/, /^Ausverkauft/, /^Nachholtermin/, /^Achtung/]
      const titleLines = lines.filter(l => !skipPatterns.some(p => p.test(l)) && l.length > 1)
      const title = titleLines[0]?.trim()
      if (!title || title.length < 2) return

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      events.push({
        title, date, time,
        locationId: 31,
        type: detectType(title),
        description: '',
        ticketUrl: href.startsWith('http') ? href : 'https://huxleysneuewelt.de' + href,
        spotifyUrl: '',
        source: 'huxleys',
        relocatedTo: relocationTarget(text)
      })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Huxleys: ${e.message}`)
  }
  return events
}

async function scrapeUberEatsMusicHall() {
  console.log('📡 Uber Eats Music Hall Berlin (Puppeteer)...')
  const events = []
  let browser
  try {
    const puppeteer = await import('puppeteer')
    browser = await puppeteer.default.launch({ headless: true, args: ['--no-sandbox'] })
    const page = await browser.newPage()
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
    await page.goto('https://www.uber-eats-music-hall.de/events-tickets/', {
      waitUntil: 'load', timeout: 60000
    })
    // Warten bis div.entry Elemente geladen sind
    await page.waitForFunction(
      () => document.querySelectorAll('div.entry').length > 0,
      { timeout: 20000 }
    ).catch(() => {})

    // Events aus div.entry extrahieren – Datum+Zeit stehen in der URL
    const rawEvents = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('div.entry')).map(div => {
        const titleLink = div.querySelector('h3.event-title a')
        const href = titleLink?.getAttribute('href') || ''
        const title = titleLink?.innerText?.trim() || ''
        return { href, title }
      }).filter(e => e.href && e.title)
    })
    await browser.close()
    browser = null

    const seen = new Set()

    for (const { href, title } of rawEvents) {
      if (!title || title.length < 2) continue
      if (/^(ABGESAGT|VERLEGT)/i.test(title)) continue

      // Datum und Zeit aus URL: /events/detail/slug/YYYY-MM-DD-HHMM
      const urlMatch = href.match(/\/(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})$/)
      if (!urlMatch) continue
      const date = `${urlMatch[1]}-${urlMatch[2]}-${urlMatch[3]}`
      const time = `${urlMatch[4]}:${urlMatch[5]}`
      if (date < today()) continue

      const key = date + title
      if (seen.has(key)) continue
      seen.add(key)

      events.push({
        title, date, time,
        locationId: 33,
        type: detectType(title),
        description: '',
        ticketUrl: href,
        spotifyUrl: '',
        source: 'ubereatsmusichall'
      })
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Uber Eats Music Hall: ${e.message}`)
  } finally {
    if (browser) await browser.close()
  }
  return events
}

async function scrapeTrinity() {
  console.log('📡 Trinity Music Berlin...')
  const events = []
  try {
    const res = await fetch('https://trinitymusic.de/events', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const locationMap = {
  'Privatclub': 4,
  'Schokoladen': 11,
  'Madame Claude': 12,
  'Supamolly': 23,
  'Kantine am Berghain': 24,
  'Mikropol': 28,
  'Prachtwerk': 38,
  'LARK': 39,
  'Wild at Heart': 9,
  'Columbiahalle': 32,
}
    const months = { Januar:1, Februar:2, März:3, April:4, Mai:5, Juni:6, Juli:7, August:8, September:9, Oktober:10, November:11, Dezember:12 }
    const seen = new Set()
    $('a[href*="/event/"]').each((_, el) => {
      const lines = $(el).text().trim().split('\n').map(l => l.trim()).filter(Boolean)
      if (lines.length < 4) return
      const day = parseInt(lines[0])
      const month = months[lines[1]]
      const year = parseInt(lines[2])
      if (!day || !month || !year) return
      const date = `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`
      if (date < today()) return
      const title = lines[3]
      const locationName = lines[4] || ''
      // Nur bekannte Locations
      const locationId = Object.entries(locationMap).find(([k]) => locationName.includes(k))?.[1]
      if (!locationId) return
      if (seen.has(date + title)) return
      seen.add(date + title)
      const href = $(el).attr('href') || ''
      const ticketUrl = href.startsWith('http') ? href : 'https://trinitymusic.de' + href
      const lower = title.toLowerCase()
      const type = lower.includes('party') || /\bdjs?\b/.test(lower) ? 'party' : lower.includes('lesung') || lower.includes('theater') || lower.includes('quiz') || lower.includes('flohmarkt') || lower.includes('kino') || lower.includes('vortrag') || lower.includes('ausstellung') || lower.includes('führung') || lower.includes('ballett') || lower.includes('tanzabend') || lower.includes('tanzshow') ? 'sonstige' : 'konzert'
      events.push({ title, date, time: '20:00', type, locationId, source: 'trinity', ticketUrl, spotifyUrl: '' })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ Trinity: ${e.message}`) }
  return events
}

async function scrapeHole44() {
  console.log('📡 Hole44 Berlin...')
  const events = []
  try {
    const res = await fetch('https://hole-berlin.de/events/', { headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' } })
    const html = await res.text()
    const $ = cheerio.load(html)
    const months = { Januar:1, Februar:2, März:3, April:4, Apr:4, Mai:5, Juni:6, Juli:7, August:8, Sep:9, September:9, Oktober:10, Okt:10, Nov:11, November:11, Dez:12, Dezember:12 }
    const seen = new Set()
    $('li').each((_, el) => {
      const link = $(el).find('a[href*="/event/"]').first()
      if (!link.length) return
      const text = $(el).text().trim()
      const dayMatch = text.match(/^(\d{1,2})/)
      if (!dayMatch) return
      const day = parseInt(dayMatch[1])
      const monthMatch = text.match(/(\p{L}+\.?)\s+\d{4}/u)
      if (!monthMatch) return
      const month = months[monthMatch[1].replace('.','')]
      if (!month) return
      const yearMatch = text.match(/\d{4}/)
      const year = yearMatch ? parseInt(yearMatch[0]) : new Date().getFullYear()
      const date = `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`
      if (date < today()) return
      const timeMatch = text.match(/(\d{1,2}):(\d{2})/)
      const time = timeMatch ? `${String(timeMatch[1]).padStart(2,'0')}:${timeMatch[2]}` : '20:00'
      const title = link.text().trim().split('\n')[0].trim()
      if (!title || seen.has(date + title)) return
      seen.add(date + title)
      const lower = title.toLowerCase()
      const type = lower.includes('party') || /\bdjs?\b/.test(lower) ? 'party' : lower.includes('lesung') || lower.includes('theater') || lower.includes('quiz') || lower.includes('flohmarkt') || lower.includes('kino') || lower.includes('vortrag') || lower.includes('ausstellung') || lower.includes('führung') || lower.includes('ballett') || lower.includes('tanzabend') || lower.includes('tanzshow') ? 'sonstige' : 'konzert'
      events.push({ title, date, time, type, locationId: 34, source: 'hole44', ticketUrl: link.attr('href') || '', spotifyUrl: '', relocatedTo: relocationTarget(text) })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ Hole44: ${e.message}`) }
  return events
}

async function scrapeBadehaus() {
  console.log('📡 Badehaus Berlin...')
  const events = []
  const seen = new Set()
  try {
    const urls = ['https://badehaus-berlin.com/concerts/', 'https://badehaus-berlin.com/events/']
    for (const url of urls) {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' } })
      const html = await res.text()
      const $ = cheerio.load(html)

      $('h2').each((_, el) => {
        const title = $(el).text().trim()
        if (!title || title.length < 2) return

        // Datum aus dem Container holen
        const container = $(el).closest('div, article, li').parent()
        const containerText = container.text()
        const dateMatch = containerText.match(/(\d{2})\.(\d{2})\.(\d{4})\s*\|\s*(\d{1,2}):(\d{2})/)
        if (!dateMatch) return

        const date = `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`
        if (date < today()) return
        const time = `${String(dateMatch[4]).padStart(2,'0')}:${dateMatch[5]}`

        if (seen.has(date + title)) return
        seen.add(date + title)

        const ticketLink = container.find('a[href*="ticket"], a[href*="eventim"], a[href*="landstreicher"], a[href*="tickettoaster"], a[href*="dice"], a[href*="vvk"]').first().attr('href') ||
                           container.find('a[href*="/events/"]').first().attr('href') ||
                           'https://badehaus-berlin.com/concerts/'

        events.push({ title, date, time, locationId: 35, type: detectType(title), description: '', ticketUrl: ticketLink, spotifyUrl: '', source: 'badehaus' })
      })
    }
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ Badehaus: ${e.message}`) }
  return events
}

async function scrapeCassiopeia() {
  console.log('📡 Cassiopeia Berlin...')
  const events = []
  try {
    const months = { Januar:1, Februar:2, März:3, April:4, Mai:5, Juni:6, Juli:7, August:8, September:9, Oktober:10, November:11, Dezember:12 }
    const seen = new Set()

    for (let page = 1; page <= 9; page++) {
      const url = page === 1 ? 'https://cassiopeia-berlin.de/club' : `https://cassiopeia-berlin.de/club?f74de34a_page=${page}`
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' } })
      const html = await res.text()
      const $ = cheerio.load(html)

      $('a[href*="/event/"]').each((_, el) => {
        const href = $(el).attr('href') || ''
        const text = $(el).text().trim()
        // Format: "Beginn\n22:00\nParty\n...\n14\n.\n03\n.\nMärz 2026\nDirty Dancing\nSat\n14\n..."
        const dateMatch = text.match(/(\d{1,2})\s*\.\s*(\d{2})\s*\.\s*(\p{L}+)\s+(\d{4})/u)
        if (!dateMatch) return
        const month = months[dateMatch[3]]
        if (!month) return
        const date = `${dateMatch[4]}-${String(month).padStart(2,'0')}-${String(dateMatch[1]).padStart(2,'0')}`
        if (date < today()) return

        const timeMatch = text.match(/Beginn\s*(\d{1,2}):(\d{2})/)
        const time = timeMatch ? `${String(timeMatch[1]).padStart(2,'0')}:${timeMatch[2]}` : '20:00'

        // Titel steht im Text direkt nach "Monat YYYY" und vor "Weekday + Datum"
        // Wochentag-Kürzel gefolgt von Tageszahl (DD.MM.) verhindert false-matches in Titeln
        const titleMatch = text.match(/(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+\d{4}\s*([\s\S]+?)\s*(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\d{1,2}\./)
        let title = titleMatch ? titleMatch[1].trim() : null
        if (!title || seen.has(date + title)) return
        seen.add(date + title)

        const ticketUrl = href.startsWith('http') ? href : 'https://cassiopeia-berlin.de' + href
        events.push({ title, date, time, locationId: 36, type: detectType(title), description: '', ticketUrl, spotifyUrl: '', source: 'cassiopeia' })
      })
    }
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ Cassiopeia: ${e.message}`) }
  return events
}

async function scrapeQuasimodo() {
  console.log('📡 Quasimodo Berlin...')
  const events = []
  const seen = new Set()
  try {
    const res = await fetch('https://quasimodo.club/events', { headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' } })
    if (res.ok) {
      const html = await res.text()
      const $ = cheerio.load(html)
      $('a[href*="/event"]').each((_, el) => {
        const text = $(el).text().trim()
        const dateMatch = text.match(/(\d{2})\.(\d{2})\.(\d{4})\s*-\s*(\d{1,2}):(\d{2})/)
        if (!dateMatch) return
        const date = `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`
        if (date < today()) return
        const time = `${String(dateMatch[4]).padStart(2,'0')}:${dateMatch[5]}`
        const title = $(el).find('h2, h3, strong, .title').first().text().trim() || text.split('\n').pop().trim()
        if (!title || title.length < 2 || seen.has(date + title)) return
        seen.add(date + title)
        const lower = title.toLowerCase()
        const type = lower.includes('party') || /\bdjs?\b/.test(lower) || lower.includes('disco') ? 'party' : 'konzert'
        events.push({ title, date, time, type, locationId: 37, source: 'quasimodo', ticketUrl: $(el).attr('href') || '', spotifyUrl: '' })
      })
    }

    // Die /events-Übersicht der Seite wirft aktuell serverseitig einen 500er (Events-Manager-Plugin
    // kaputt). Als Ersatz die kleine "Neu im Programm"-Tabelle auf der Startseite nutzen.
    if (events.length === 0) {
      const homeRes = await fetch('https://quasimodo.club/', { headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' } })
      if (homeRes.ok) {
        const $ = cheerio.load(await homeRes.text())
        $('tr').each((_, el) => {
          const day = $(el).find('.date .day').first().text().replace('.', '').trim()
          const month = $(el).find('.date .month').first().text().replace('.', '').trim()
          const year2 = $(el).find('.date .year').first().text().replace('.', '').trim()
          if (!day || !month || !year2) return
          const date = `20${year2.padStart(2,'0')}-${month.padStart(2,'0')}-${day.padStart(2,'0')}`
          if (date < today()) return
          const a = $(el).find('a').first()
          const title = a.text().trim()
          if (!title || seen.has(date + title)) return
          seen.add(date + title)
          events.push({ title, date, time: '20:00', type: detectType(title), locationId: 37, source: 'quasimodo', ticketUrl: a.attr('href') || 'https://quasimodo.club/events', spotifyUrl: '', description: '' })
        })
      }
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ Quasimodo: ${e.message}`) }
  return events
}

async function scrapeLark() {
  console.log('📡 LARK Berlin...')
  const events = []
  try {
    const res = await fetch('https://larkberlin.com/events/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()

    // Struktur: div.event-card enthält:
    //   div[thumbnail] (img), div[date] ("26/03Thu"), div[text] (div[title] → a → h4)
    // Selektiere h4 in Event-Link und finde div[class*="date"] in der Event-Card
    $('a[href*="/event/"] h4').each((_, el) => {
      const anchor = $(el).closest('a')
      const href = anchor.attr('href') || ''
      if (!href.includes('/event/')) return

      const title = $(el).text().trim()
      if (!title || title.length < 2) return

      // Event-Card ist übergeordneter Container mit "event-card" in Klasse
      const card = $(el).closest('[class*="event-card"]').length
        ? $(el).closest('[class*="event-card"]')
        : anchor.parent().parent().parent()

      // Datum aus div[class*="date"]: Text "26/03Thu" oder "26/03"
      const dateText = card.find('div[class*="date"]').first().text().trim()
      const match = dateText.match(/(\d{2})\/(\d{2})/)
      if (!match) return

      const day   = match[1]
      const month = match[2]

      const now = new Date()
      const curMonth = now.getMonth() + 1
      const year = parseInt(month) < curMonth - 1
        ? now.getFullYear() + 1
        : now.getFullYear()
      const date = `${year}-${month}-${day}`
      if (date < today()) return

      const link = href.startsWith('http') ? href : 'https://larkberlin.com' + href

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      events.push({
        title,
        date,
        time: '20:00',
        locationId: 39,
        type: detectType(title),
        description: '',
        ticketUrl: link,
        spotifyUrl: '',
        source: 'lark'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ LARK: ${e.message}`)
  }
  return events
}

async function scrapeSlaughterhouse() {
  console.log('📡 Slaughterhouse Berlin...')
  const events = []
  try {
    const res = await fetch('https://slaughterhouse-berlin.de/konzerte/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()

    // Datum-Paragraphen finden: "14.03.2026"
    $('p, div').each((_, el) => {
      const text = $(el).text().trim()
      const dateMatch = text.match(/^(\d{2})\.(\d{2})\.(\d{4})/)
      if (!dateMatch) return
      const date = `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`
      if (date < today()) return

      // Titel aus strong/b Tag
      const title = $(el).find('strong, b').first().text().trim()
        .replace(/^Konzert\s*[\+&]?\s*Party:\s*/i, '')
        .replace(/^Konzert:\s*/i, '')
        .replace(/^Party:\s*/i, '')
        .trim()
      if (!title || seen.has(date + title)) return
      seen.add(date + title)

      const blockText = $(el).text()
      const timeMatch = blockText.match(/Doors?:?\s*(\d{1,2}):(\d{2})/)
      const time = timeMatch ? `${String(timeMatch[1]).padStart(2,'0')}:${timeMatch[2]}` : '21:00'

      const ticketLink = $(el).find('a[href*="tixforgigs"], a[href*="ra.co"]').first().attr('href') ||
                         $(el).next().find('a[href*="tixforgigs"], a[href*="ra.co"]').first().attr('href') ||
                         'https://slaughterhouse-berlin.de/konzerte/'

      events.push({ title, date, time, locationId: 40, type: detectType(title), description: '', ticketUrl: ticketLink, spotifyUrl: '', source: 'slaughterhouse' })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ Slaughterhouse: ${e.message}`) }
  return events
}

async function scrapePeterEdel() {
  console.log('📡 Kulturhaus Peter Edel Berlin...')
  const events = []
  try {
    const res = await fetch('https://www.peteredel.de/events/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const months = {
      JANUAR:1,FEBRUAR:2,'MÄRZ':3,APRIL:4,MAI:5,JUNI:6,
      JULI:7,AUGUST:8,SEPTEMBER:9,OKTOBER:10,NOVEMBER:11,DEZEMBER:12
    }
    let currentMonth = 0
    const seen = new Set()

    // Unbrauchbare Titel-Muster
    const isBadTitle = (t) =>
      !t ||
      t.length < 3 ||
      /^Tickets/i.test(t) ||
      /^Abgesagt/i.test(t) ||
      /^Ausverkauft/i.test(t) ||
      /^Details/i.test(t) ||
      /^Abendkasse/i.test(t) ||
      /^\d+[,.]/.test(t) ||       // fängt mit Preis an
      /^zzgl\./i.test(t)

    // Monatsüberschriften aus h1 extrahieren
    $('h1').each((_, el) => {
      const m = $(el).text().trim().match(/^(\S+)\s+(\d{4})$/)
      if (m) {
        currentMonth = months[m[1].toUpperCase()] || currentMonth
      }
    })

    // Alle h3 in Dokumentreihenfolge – Datum-h3 dann Titel-h3 sequenziell
    const allH3 = $('h3').toArray()
    for (let i = 0; i < allH3.length; i++) {
      const text = $(allH3[i]).text().trim()

      // Datum-h3: "SA | 14.03." oder "DO | 02.04."
      const dateMatch = text.match(/\|\s*(\d{1,2})\.(\d{2})\./)
      if (!dateMatch) continue

      const day   = parseInt(dateMatch[1])
      const month = parseInt(dateMatch[2])
      const nowDate = new Date()
      const year  = month < nowDate.getMonth() + 1 ? nowDate.getFullYear() + 1 : nowDate.getFullYear()
      const date  = `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`
      if (date < today()) continue

      // Nachfolgende h3s bis zum nächsten Datum-h3 durchsuchen
      let title = ''
      let titleEl = null
      for (let j = i + 1; j < allH3.length; j++) {
        const candidate = $(allH3[j]).text().trim()
        if (/\|\s*\d{1,2}\.\d{2}\./.test(candidate)) break  // nächstes Datum-h3
        if (!isBadTitle(candidate)) {
          title = candidate
          titleEl = $(allH3[j])
          break
        }
      }
      if (!title || isBadTitle(title)) continue
      if (/ausverkauft|abgesagt/i.test(title)) continue

      const rawHref = titleEl?.find('a').first().attr('href') || ''
      const ticketUrl = rawHref
        ? (rawHref.startsWith('http') ? rawHref : 'https://www.peteredel.de' + rawHref)
        : 'https://www.peteredel.de/events/'

      const key = date + title
      if (seen.has(key)) continue
      seen.add(key)

      events.push({
        title, date, time: '20:00',
        locationId: 41,
        type: detectType(title),
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'peter-edel'
      })
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Peter Edel: ${e.message}`)
  }
  return events
}

async function scrapeTheaterImDelphi() {
  console.log('📡 Theater im Delphi Berlin...')
  const events = []
  try {
    const res = await fetch('https://theater-im-delphi.de/programm/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const months = { Januar:1, Februar:2, März:3, April:4, Mai:5, Juni:6, Juli:7, August:8, September:9, Oktober:10, November:11, Dezember:12 }
    let currentMonth = new Date().getMonth() + 1
    let currentYear = new Date().getFullYear()
    const seen = new Set()
    $('h2, tr').each((_, el) => {
      // Monatsüberschrift
      if ($(el).is('h2')) {
        const text = $(el).text().trim()
        const monthMatch = text.match(/^(\p{L}+)\s+(\d{4})$/u)
        if (monthMatch) {
          currentMonth = months[monthMatch[1]] || currentMonth
          currentYear = parseInt(monthMatch[2])
        }
        return
      }
      // Tabellenzeile
      const firstCell = $(el).find('td').first().text().trim()
      const dayMatch = firstCell.match(/^(\d{1,2})/)
      if (!dayMatch) return
      const timeMatch = firstCell.match(/(\d{1,2}):(\d{2})\s*Uhr/)
      if (!timeMatch) return
      const day = parseInt(dayMatch[1])
      const date = `${currentYear}-${String(currentMonth).padStart(2,'0')}-${String(day).padStart(2,'0')}`
      if (date < today()) return
      const time = `${String(timeMatch[1]).padStart(2,'0')}:${timeMatch[2]}`
      const titleEl = $(el).find('td').eq(1)
      const title = titleEl.find('a').first().text().trim() || titleEl.text().trim().split('\n')[0].trim()
      if (!title || seen.has(date + title)) return
      seen.add(date + title)
      const eventLink = titleEl.find('a[href*="theater-im-delphi"]').first().attr('href')
      const ticketLink = eventLink || $(el).find('a[href*="ticket"], a[href*="eventim"], a[href*="feverup"]').first().attr('href') || 'https://theater-im-delphi.de/programm/'
      const lower = title.toLowerCase()
      const category = $(el).find('td').first().text().toLowerCase()
      const type = category.includes('party') || lower.includes('party') || /\bdjs?\b/.test(lower) ? 'party' :
                   category.includes('tanz') || category.includes('lesung') || category.includes('theater') || category.includes('comedy') || category.includes('kinder') ? 'sonstige' :
                   lower.includes('lesung') || lower.includes('theater') || lower.includes('quiz') || lower.includes('flohmarkt') || lower.includes('ballett') || lower.includes('tanzabend') || lower.includes('tanzshow') ? 'sonstige' : 'konzert'
      events.push({ title, date, time, type, locationId: 42, source: 'theater-im-delphi', ticketUrl: ticketLink, spotifyUrl: '' })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ Theater im Delphi: ${e.message}`) }
  return events
}

async function scrapeZigZag() {
  console.log('📡 ZigZag Jazzclub Berlin...')
  const events = []
  try {
    const res = await fetch('https://www.zigzag-jazzclub.berlin/programmneu', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const months = { Jan:1, Feb:2, Mar:3, Apr:4, May:5, Jun:6, Jul:7, Aug:8, Sep:9, Oct:10, Nov:11, Dec:12 }
    const seen = new Set()

    $('a[href*="/program-mai/"]').each((_, el) => {
      const title = $(el).text().trim().replace(/\s+/g, ' ')
      if (!title || title.length < 3) return
      // Neben dem Titel-Link gibt es fürs selbe Event noch einen Datums-Badge-Link ("Aug 18")
      // und einen "Read more"-Link mit demselben href — beide sind kein echter Titel
      if (/^read more/i.test(title)) return
      if (/^\w{3}\s*\d{1,2}$/.test(title)) return

      // Datum direkt nach dem Link als Text
      const dateText = $(el).closest('div, article, li').find('p, time, [class*="date"]').first().text().trim() ||
                       $(el).parent().next().text().trim()

      // Website zeigt volle englische Monatsnamen ("August 18, 2026")
      const dateMatch = dateText.match(/(\w+)\s+(\d{1,2}),\s+(\d{4})/)
      if (!dateMatch) return
      const month = months[dateMatch[1].slice(0, 3)]
      if (!month) return
      const date = `${dateMatch[3]}-${String(month).padStart(2,'0')}-${String(dateMatch[2]).padStart(2,'0')}`
      if (date < today()) return
      if (seen.has(date + title)) return
      seen.add(date + title)

      const href = $(el).attr('href') || ''
      const ticketUrl = href.startsWith('http') ? href : 'https://www.zigzag-jazzclub.berlin' + href
      events.push({ title, date, time: '20:00', locationId: 43, type: detectType(title), description: '', ticketUrl, spotifyUrl: '', source: 'zigzag' })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) { console.log(`  ✗ ZigZag: ${e.message}`) }
  return events
}

async function scrapeHolzmarkt() {
  console.log('📡 Säälchen / Holzmarkt Berlin...')
  const events = []
  try {
    const res = await fetch('https://www.holzmarkt.com/kalender', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()

    // Struktur: div.event-date-image → div.event-date → time → span.cal--day + span.cal--month
    // h2 a[href*="/veranstaltung/"] für den Titel
    const monthMapDE = {
      'Jan':'01','Feb':'02','März':'03','Apr':'04','Mai':'05','Jun':'06',
      'Jul':'07','Aug':'08','Sep':'09','Okt':'10','Nov':'11','Dez':'12',
      'März':'03','Mär':'03','Oktober':'10','Dezember':'12','Januar':'01','Februar':'02',
      'April':'04','Juni':'06','Juli':'07','August':'08','September':'09','November':'11'
    }
    const now = new Date()
    const curMonth = now.getMonth() + 1

    $('h2 a[href*="/veranstaltung/"]').each((_, el) => {
      const title = $(el).text().trim()
      if (!title || title.length < 2) return

      const container = $(el).closest('[class*="event"], article, div.views-row, li')
        .length ? $(el).closest('[class*="event"], article, div.views-row, li')
                : $(el).parent().parent().parent()

      // Datum: span.cal--day + span.cal--month
      const dayRaw   = container.find('span.cal--day').first().text().trim()   // "08."
      const monthRaw = container.find('span.cal--month').first().text().trim() // "Apr."

      const day = parseInt(dayRaw)
      const monthKey = monthRaw.replace('.','').trim()
      const month = monthMapDE[monthKey]
      if (!day || !month) return

      const year = parseInt(month) < curMonth - 1
        ? now.getFullYear() + 1
        : now.getFullYear()
      const date = `${year}-${month}-${String(day).padStart(2,'0')}`
      if (date < today()) return

      // Zeit aus Container-Text "HH:MM Uhr"
      const cText = container.text()
      const timeMatch = cText.match(/(\d{1,2}):(\d{2})\s*Uhr/)
      const time = timeMatch
        ? `${String(timeMatch[1]).padStart(2,'0')}:${timeMatch[2]}`
        : '20:00'

      // Ticket-URL
      const ticketUrl = container.find('a[href*="eventim"], a[href*="tixforgigs"]').first().attr('href')
        || 'https://www.holzmarkt.com' + ($(el).attr('href') || '/kalender')

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      events.push({
        title,
        date,
        time,
        locationId: 45,
        type: detectType(title),
        description: '',
        ticketUrl: ticketUrl || 'https://www.holzmarkt.com/kalender',
        spotifyUrl: '',
        source: 'holzmarkt'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Säälchen/Holzmarkt: ${e.message}`)
  }
  return events
}

async function scrapeMoritzbastei() {
  console.log('📡 Moritzbastei Leipzig (Puppeteer)...')
  const events = []
  let browser
  try {
    const puppeteer = await import('puppeteer')
    browser = await puppeteer.default.launch({ headless: true, args: ['--no-sandbox'] })
    const page = await browser.newPage()
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
    await page.goto('https://www.moritzbastei.de/programm-tickets-veranstaltungen', {
      waitUntil: 'load', timeout: 60000
    })

    // "Mehr laden" so oft klicken bis der Button weg ist
    let loadMore = true
    let clicks = 0
    while (loadMore && clicks < 10) {
      const btn = await page.$('button:not([disabled])')
        .then(async el => {
          if (!el) return null
          const text = await el.evaluate(e => e.textContent?.trim())
          return text?.includes('Mehr laden') || text?.includes('mehr laden') ? el : null
        })
        .catch(() => null)

      // Genauer: Button mit Text "Mehr laden"
      const moreBtn = await page.evaluate(() => {
        const btns = [...document.querySelectorAll('button, a')]
        return btns.find(b => b.textContent?.trim().toLowerCase().includes('mehr laden'))
          ? true : false
      })

      if (!moreBtn) break

      await page.evaluate(() => {
        const btns = [...document.querySelectorAll('button, a')]
        const btn = btns.find(b => b.textContent?.trim().toLowerCase().includes('mehr laden'))
        if (btn) btn.click()
      })
      await new Promise(r => setTimeout(r, 2000))
      clicks++
    }

    const html = await page.content()
    const $ = cheerio.load(html)
    const seen = new Set()

    // Event-Links: /event/KATEGORIE/YYYY-MM-DD/slug
    $('a[href*="/event/"]').each((_, el) => {
      const href = $(el).attr('href') || ''
      const urlMatch = href.match(/\/event\/[^/]+\/(\d{4})-(\d{2})-(\d{2})\//)
      if (!urlMatch) return

      const date = `${urlMatch[1]}-${urlMatch[2]}-${urlMatch[3]}`
      if (date < today()) return

      const container = $(el).closest('article, li, div').filter((_, c) =>
        $(c).find('h3').length > 0
      ).first()

      const title = container.find('h3').first().text().trim()
      if (!title || title.length < 2) return

      const containerText = container.text()
      const timeMatch = containerText.match(/(\d{2}):(\d{2})\s+Uhr/)
      const time = timeMatch ? `${timeMatch[1]}:${timeMatch[2]}` : '20:00'

      const ticketUrl = container.find('a[href*="tixforgigs"], a[href*="eventim"]')
        .first().attr('href')
        || (href.startsWith('http') ? href : 'https://www.moritzbastei.de' + href)

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      events.push({
        title, date, time,
        locationId: 18,
        type: detectType(title),
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'moritzbastei'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Moritzbastei: ${e.message}`)
  } finally {
    if (browser) await browser.close()
  }
  return events
}

async function scrapeWildAtHeart() {
  console.log('📡 Wild At Heart Berlin...')
  const events = []
  try {
    const res = await fetch('https://www.wildatheartberlin.de/concerts.php', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()

    const monthMap = {
      '01':'01','02':'02','03':'03','04':'04','05':'05','06':'06',
      '07':'07','08':'08','09':'09','10':'10','11':'11','12':'12'
    }

    $('table tr').each((_, row) => {
      const cells = $(row).find('td')
      if (cells.length < 2) return

      const dateText = $(cells[0]).text().trim()
      const contentText = $(cells[1]).text().trim()

      // Datum: "Sa 14.03." oder "Fr 20.03."
      const dateMatch = dateText.match(/(\d{2})\.(\d{2})\./)
      if (!dateMatch) return

      const day   = dateMatch[1]
      const month = dateMatch[2]
      // Jahr bestimmen
      const now = new Date()
      const curMonth = now.getMonth() + 1
      const year = parseInt(month) < curMonth - 1
        ? now.getFullYear() + 1
        : now.getFullYear()
      const date = `${year}-${month}-${day}`
      if (date < today()) return

      // Alle in Anführungszeichen genannten Bandnamen - meist Headliner + Support, z.B.
      // '"DeeCracks" (Punk-Rock) "Power Apes" (Rock)' - bewusst nicht nur die erste, sonst
      // ginge der Support-Act komplett verloren.
      const titleMatches = contentText.match(/"([^"]+)"/g)
      if (!titleMatches) return
      const title = titleMatches.map(t => t.slice(1, -1).trim()).filter(t => t.length >= 2).join(' + ')
      if (!title) return

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      events.push({
        title,
        date,
        time: '21:00',
        locationId: 9,
        type: detectType(title),
        description: '',
        ticketUrl: 'https://www.wildatheartberlin.de/concerts.php',
        spotifyUrl: '',
        source: 'wildatheart'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Wild At Heart: ${e.message}`)
  }
  return events
}

async function scrapeColumbiaTheater() {
  console.log('📡 Columbia Theater Berlin...')
  const events = []
  try {
    const res = await fetch('https://columbia-theater.de/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    const seen = new Set()

    $('a[href*="/event/"]').each((_, el) => {
      const href = $(el).attr('href') || ''
      // Datum aus URL: /event/20260319-peter-hook/
      const urlMatch = href.match(/\/event\/(\d{4})(\d{2})(\d{2})-/)
      if (!urlMatch) return
      const date = `${urlMatch[1]}-${urlMatch[2]}-${urlMatch[3]}`
      if (date < today()) return

      // Titel aus h2
      const title = $(el).find('h2').first().text().trim()
      if (!title || title.length < 2) return

      // Abgesagte/Verlegte Events filtern
      const fullText = $(el).text()
      if (/Abgesagt|Canceled|Verlegt|Relocated/i.test(fullText)) return

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      events.push({
        title,
        date,
        time: '20:00',
        locationId: 10, // Columbia Theater Berlin
        type: detectType(title),
        description: '',
        ticketUrl: href.startsWith('http') ? href : 'https://columbia-theater.de' + href,
        spotifyUrl: '',
        source: 'columbiatheater'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Columbia Theater: ${e.message}`)
  }
  return events
}

async function scrapePrachtwerk() {
  // SociableKit/AccentAPI liefert Facebook-Events als JSON – kein Puppeteer nötig
  console.log('📡 Prachtwerk Berlin (AccentAPI)...')
  const events = []
  try {
    const res = await fetch('https://data.accentapi.com/feed/35219.json', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const data = await res.json()
    const seen = new Set()

    for (const e of (data.events || [])) {
      const date = e.start_date_raw  // YYYY-MM-DD
      if (!date || date < today()) continue

      // Berliner Lokalzeit aus Unix-Timestamp
      const dt = new Date(parseInt(e.start_timestamp) * 1000)
      const time = dt.toLocaleTimeString('de-DE', {
        hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin'
      })

      // Venue-/Stadtangaben aus Titel entfernen: "ARTIST - Berlin, Prachtwerk"
      let title = (e.name || '')
        .replace(/\s*[-–|,]\s*Berlin[,\s][^|]*/i, '')
        .replace(/\s*[-–|]\s*Prachtwerk[^|]*/i, '')
        .replace(/,?\s*Berlin$/i, '')
        .trim()
      title = cutAtWord(title, 80)
      if (!title || title.length < 2) continue

      const key = date + title
      if (seen.has(key)) continue
      seen.add(key)

      // Ticket-URL: nicht-Eventim Ticket-Link, dann Facebook-Event, dann Eventim, dann Fallback
      const ticketUri = e.ticket_uri || ''
      const fbLink = e.html_link || ''
      let ticketUrl
      if (ticketUri && !ticketUri.includes('eventim.de')) {
        ticketUrl = ticketUri
      } else if (fbLink) {
        ticketUrl = fbLink
      } else if (ticketUri) {
        ticketUrl = ticketUri
      } else {
        ticketUrl = 'https://www.prachtwerkberlin.com/live-music-events'
      }

      // Beschreibung auf 120 Zeichen kürzen
      let desc = (e.description || '').replace(/<[^>]+>/g, '').trim()
      if (desc.length > 120) {
        const cut = desc.lastIndexOf(' ', 120)
        desc = desc.slice(0, cut > 0 ? cut : 120).trim() + '…'
      }

      events.push({
        title, date, time,
        locationId: 38,
        type: detectType(title),
        description: desc,
        ticketUrl,
        spotifyUrl: '',
        source: 'prachtwerk'
      })
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Prachtwerk: ${e.message}`)
  }
  return events
}

async function scrapeTheaterDesWestens() {
  console.log('📡 Theater des Westens Berlin (Puppeteer)...')
  const events = []
  const seen = new Set()
  let browser
  try {
    const puppeteer = await import('puppeteer')
    browser = await puppeteer.default.launch({ headless: true, args: ['--no-sandbox'] })
    const page = await browser.newPage()
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36')

    // Übersichtsseite laden
    await page.goto('https://www.berlin.de/tickets/suche/orte/theater-des-westens-e83a20b7-1417-4598-b3f6-d3563b308ea2/', {
      waitUntil: 'load', timeout: 60000
    })
    await page.waitForFunction(
      () => document.querySelectorAll('article.teaser--event').length > 0,
      { timeout: 20000 }
    ).catch(() => {})

    // Alle Event-Karten auslesen
    const cards = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('article.teaser--event')).map(art => {
        const titleEl = art.querySelector('a.js-ems-event-teaser-heading')
        const title = titleEl?.innerText?.trim() || ''
        const href = titleEl?.href || ''
        const lines = art.innerText.split('\n').map(l => l.trim()).filter(Boolean)
        // Genre steht in der 3. nicht-leeren Zeile (nach Bildnachweis und Titel)
        const genre = lines[2] || ''
        // Uhrzeit optional matchen (nicht im selben Pflicht-Match wie das Datum) - sonst
        // würden Termine mit noch unbekannter Uhrzeit ("tba") komplett durchfallen, wie es
        // bei der Zitadelle Spandau (anderer Scraper, gleiches Regex-Muster) passiert ist.
        const dateMatch = art.innerText.match(/(\d{1,2})\.\s*(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+(\d{4})(?:,\s*(\d{2}:\d{2}))?/)
        const weitereMatch = art.innerText.match(/\((\d+) weitere[rn]? Termin/)
        return {
          title, href, genre,
          firstDate: dateMatch ? dateMatch[0] : null,
          weitereTermine: weitereMatch ? parseInt(weitereMatch[1]) : 0
        }
      })
    })

    const monthMap = { Januar:'01',Februar:'02',März:'03',April:'04',Mai:'05',Juni:'06',Juli:'07',August:'08',September:'09',Oktober:'10',November:'11',Dezember:'12' }

    function parseGermanDate(str) {
      // "01. Juni 2026, 19:00" oder "09. November 2026, 19:30" - Uhrzeit optional, s.o.
      const m = str.match(/(\d{1,2})\.\s*(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+(\d{4})(?:,\s*(\d{2}:\d{2}))?/)
      if (!m) return null
      return { date: `${m[3]}-${monthMap[m[2]]}-${String(m[1]).padStart(2,'0')}`, time: m[4] || '20:00' }
    }

    for (const card of cards) {
      // Musicals komplett überspringen
      if (card.genre === 'Musical') continue
      if (!card.title || !card.href) continue

      if (card.weitereTermine === 0) {
        // Nur ein Termin – direkt aus der Übersicht nehmen
        if (!card.firstDate) continue
        const parsed = parseGermanDate(card.firstDate)
        if (!parsed || parsed.date < today()) continue
        const key = parsed.date + card.title
        if (!seen.has(key)) {
          seen.add(key)
          events.push({ title: card.title, date: parsed.date, time: parsed.time, locationId: 46, type: detectType(card.title), description: '', ticketUrl: card.href, spotifyUrl: '', source: 'theaterdeswestens' })
        }
      } else {
        // Mehrere Termine → Detailseite laden
        await page.goto(card.href, { waitUntil: 'load', timeout: 60000 })
        await new Promise(r => setTimeout(r, 1000))
        const bodyText = await page.evaluate(() => document.body.innerText)
        // Alle DD.MM.YYYY + HH:MM Muster extrahieren
        const datePattern = /(\d{2})\.(\d{2})\.(\d{4})\n(\d{2}:\d{2}) Uhr/g
        let m
        while ((m = datePattern.exec(bodyText)) !== null) {
          const date = `${m[3]}-${m[2]}-${m[1]}`
          const time = m[4]
          if (date < today()) continue
          const key = date + card.title
          if (!seen.has(key)) {
            seen.add(key)
            events.push({ title: card.title, date, time, locationId: 46, type: detectType(card.title), description: '', ticketUrl: card.href, spotifyUrl: '', source: 'theaterdeswestens' })
          }
        }
      }
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Theater des Westens: ${e.message}`)
  } finally {
    if (browser) await browser.close()
  }
  return events
}

async function scrapeZitadelleSpandau() {
  console.log('📡 Zitadelle Spandau Berlin...')
  const events = []
  const seen = new Set()
  const monthMap = { Januar:'01',Februar:'02',März:'03',April:'04',Mai:'05',Juni:'06',Juli:'07',August:'08',September:'09',Oktober:'10',November:'11',Dezember:'12' }
  try {
    const res = await fetch('https://citadel-music-festival.de/events', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)

    $('article.cmf-card').each((_, el) => {
      const title = $(el).find('h3.cmf-title').first().text().trim()
      if (!title) return

      // Datum aus aria-label: "Event: Fat Freddy's Drop, 05. Juni 2026, Beginn 19:00 – Ausverkauft"
      // Uhrzeit separat matchen statt im selben Regex zu verlangen - sonst fiel z.B. "Amy
      // Macdonald, 14. Juli 2027, Beginn tba. – Ausverkauft" (Zeit noch nicht bekannt) komplett
      // durch den Filter, obwohl das Event selbst gültig ist.
      const ariaLabel = $(el).find('a.cmf-link').attr('aria-label') || ''
      const dateMatch = ariaLabel.match(/(\d{1,2})\.\s*(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+(\d{4})/)
      if (!dateMatch) return
      const date = `${dateMatch[3]}-${monthMap[dateMatch[2]]}-${String(dateMatch[1]).padStart(2,'0')}`
      const timeMatch = ariaLabel.match(/Beginn\s+(\d{2}:\d{2})/)
      const time = timeMatch ? timeMatch[1] : '20:00'
      if (date < today()) return

      const href = $(el).find('a.cmf-link').attr('href') || 'https://citadel-music-festival.de/events'

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      events.push({
        title, date, time,
        locationId: 47,
        type: detectType(title),
        description: '',
        ticketUrl: href,
        spotifyUrl: '',
        source: 'zitadellespandau'
      })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Zitadelle Spandau: ${e.message}`)
  }
  return events
}

async function scrapeMVBLeipzig() {
  console.log('📡 MVB Leipzig (ICS)...')
  const events = []
  const seen = new Set()
  try {
    const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }

    // My-Calendar-WordPress-Plugin: HTML-Seite liefert per Query-Param nur einzelne Monate
    // und deren "nächster Monat"-Link führt inzwischen ins Leere (404). Der ICS-Export
    // desselben Plugins liefert dieselben Monatsausschnitte zuverlässig als iCal.
    const now = new Date()
    const urls = []
    for (let i = 0; i <= 4; i++) {
      const cur = new Date(now.getFullYear(), now.getMonth() + i, 1)
      const nxt = new Date(now.getFullYear(), now.getMonth() + i + 1, 1)
      urls.push(`https://mvb-leipzig.de/feed/my-calendar-ics/?dy=1&month=${cur.getMonth() + 1}&nmonth=${nxt.getMonth() + 1}&nyr=${nxt.getFullYear()}&time=month&yr=${cur.getFullYear()}`)
    }

    const feeds = await Promise.all(urls.map(url => fetch(url, { headers }).then(r => r.ok ? r.text() : null)))
    for (const text of feeds) {
      if (!text) continue
      let vevents
      try {
        const comp = new ICAL.Component(ICAL.parse(text))
        vevents = comp.getAllSubcomponents('vevent')
      } catch { continue }

      for (const ve of vevents) {
        let ev
        try { ev = new ICAL.Event(ve) } catch { continue }
        const title = (ev.summary || '').trim()
        if (!title || !ev.startDate) continue

        // Ganztägige Termine (VALUE=DATE) sind "floating" - über toJSDate() liefe die
        // lokale Zeitzone des Runners mit rein und würde das Datum verschieben.
        // Direkt die iCal-Datumsfelder nehmen statt über ein JS-Date zu gehen.
        // Auch bei Terminen mit Uhrzeit die Rohfelder nehmen: der Feed beschriftet seine Ortszeit
        // mit TZID=Etc/GMT+0 (Wandzeit 20:00 steht als 20:00 drin) - über toJSDate()/UTC hing das
        // Ergebnis davon ab, wie das Plugin die Zone deklariert
        const d = ev.startDate
        const date = `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`
        const time = d.isDate ? '20:00' : `${String(d.hour).padStart(2, '0')}:${String(d.minute).padStart(2, '0')}`
        if (date < today()) continue

        const key = date + title
        if (seen.has(key)) continue
        seen.add(key)

        const ticketUrl = ve.getFirstPropertyValue('url') || 'https://mvb-leipzig.de/events/'

        events.push({
          title, date, time,
          locationId: 48,
          // "categories" ist bei diesem Feed nur ein fixes Serien-Label ("Dark-Party") für
          // alle Events, keine echte Pro-Event-Kategorie - daher nicht für die Typ-Erkennung nutzen
          type: detectType(title),
          description: '',
          ticketUrl,
          spotifyUrl: '',
          source: 'mvbleipzig'
        })
      }
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ MVB Leipzig: ${e.message}`)
  }
  return events
}

async function scrapeNaTo() {
  console.log('📡 naTo Leipzig...')
  const events = []
  try {
    const res = await fetch('https://nato-leipzig.de/programm/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const $ = cheerio.load(await res.text())
    $('div.event').each((_, el) => {
      const link = $(el).find('a.link')
      const href = link.attr('href') || ''
      // Datum steckt am Ende der URL: /programm/event-name-2026-04-05/
      const dateMatch = href.match(/(\d{4}-\d{2}-\d{2})\/?$/)
      if (!dateMatch) return
      const date = dateMatch[1]
      if (date < today()) return
      const time = parseTime($(el).find('span.time').text().trim())
      const title = $(el).find('span.name').text().trim()
      if (!title) return
      const ticketEl = $(el).find('a.ticket')
      const ticketHref = ticketEl.attr('href') || ''
      const ticketUrl = ticketHref && ticketHref !== 'n.a.' ? ticketHref : `https://nato-leipzig.de${href}`
      const typ = $(el).attr('data-typ') || ''
      const type = typ.toLowerCase() === 'konzert' ? 'konzert' : detectType(title)
      events.push({ title, date, time, locationId: 49, type, description: '', ticketUrl, spotifyUrl: '', source: 'nato' })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ naTo: ${e.message}`)
  }
  return events
}

async function scrapeNochBesserLeben() {
  console.log('📡 Noch Besser Leben...')
  const events = []
  try {
    const res = await fetch('https://www.nochbesserleben.com/veranstaltungen/', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const $ = cheerio.load(await res.text())
    // Monat/Jahr aus h3.monthSeperator merken, Events aus li
    let currentYear = new Date().getFullYear()
    let currentMonth = new Date().getMonth() + 1
    const monthMap = { januar:1,february:1,februar:2,märz:3,april:4,mai:5,juni:6,juli:7,august:8,september:9,oktober:10,november:11,dezember:12 }
    $('.events ul').children().each((_, el) => {
      if (el.name === 'h3' && $(el).hasClass('monthSeperator')) {
        const text = $(el).text().toLowerCase().trim() // "april 2026"
        const yMatch = text.match(/(\d{4})/)
        if (yMatch) currentYear = parseInt(yMatch[1])
        for (const [name, num] of Object.entries(monthMap)) {
          if (text.includes(name)) { currentMonth = num; break }
        }
        return
      }
      if (el.name !== 'li') return
      const title = $(el).find('.artist').first().text().trim()
      if (!title) return
      // Datum aus <b>-Tag: "Samstag 4.04.2026 – 20:00:00"
      const bText = $(el).find('b').text()
      const parsed = parseGermanDate(bText)
      const date = parsed || (() => {
        const dayEl = $(el).find('.eventDateIcon span').eq(1).text().trim()
        const day = parseInt(dayEl)
        if (!day) return null
        return `${currentYear}-${String(currentMonth).padStart(2,'0')}-${String(day).padStart(2,'0')}`
      })()
      if (!date || date < today()) return
      const timeMatch = bText.match(/(\d{1,2}):(\d{2}):\d{2}/)
      const time = timeMatch ? `${timeMatch[1].padStart(2,'0')}:${timeMatch[2]}` : '20:00'
      // Nicht jedes Event hat einen Ticketshop (viele sind Tür-/freier Eintritt) - dann auf
      // den Anker des Events auf der Seite verlinken statt nur auf die generische Übersicht
      const realTicketUrl = $(el).find('a[href*="tixforgigs"], a[href*="eventim"], a[href*="ticket"], a[href*="ra.co"], a[href*="dice.fm"], a[href*="residentadvisor"]').first().attr('href')
      const ticketUrl = realTicketUrl || (el.attribs.id ? `https://www.nochbesserleben.com/veranstaltungen/#${el.attribs.id}` : 'https://www.nochbesserleben.com/veranstaltungen/')
      events.push({
        title, date, time, locationId: 50,
        type: detectType(title),
        description: '', ticketUrl,
        spotifyUrl: '', source: 'nbl'
      })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Noch Besser Leben: ${e.message}`)
  }
  return events
}

async function scrapeNeuesSchauspiel() {
  console.log('📡 Neues Schauspiel Leipzig...')
  const events = []
  try {
    const res = await fetch('https://neuesschauspielleipzig.de/spielplan', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const $ = cheerio.load(await res.text())
    $('article.single-event').each((_, el) => {
      // Abgesagte Events überspringen
      if ($(el).attr('data-category') === 'entfallt-leider') return
      // Unix-Timestamp im date-Attribut nutzen
      const ts = parseInt($(el).attr('date'))
      if (!ts) return
      const d = new Date(ts * 1000)
      // Berliner Datum: toISOString() wäre UTC, Beginn zwischen 0 und 2 Uhr läge am Vortag
      const date = d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })
      if (date < today()) return
      const timeEl = $(el).find('.time').text().trim()
      const time = parseTime(timeEl)
      // Titel: h4.title enthält eine innere div.category, die wir rauswerfen
      const titleEl = $(el).find('h4.title').clone()
      titleEl.find('div').remove()
      const title = titleEl.text().trim()
      if (!title) return
      const eventLink = $(el).find('a.title-link').attr('href') || ''
      const ticketLink = $(el).find('.tickets a').attr('href') || ''
      const ticketUrl = ticketLink || eventLink || 'https://neuesschauspielleipzig.de/spielplan'
      const cat = $(el).attr('data-category') || ''
      const type = cat === 'konzert' ? 'konzert' : detectType(title)
      events.push({ title, date, time, locationId: 51, type, description: '', ticketUrl, spotifyUrl: '', source: 'nsl' })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Neues Schauspiel: ${e.message}`)
  }
  return events
}

async function scrapeNeueZukunft() {
  console.log('📡 Neue Zukunft Berlin (Elfsight)...')
  const events = []
  try {
    const widgetId = 'e767cbbe-0026-4173-a511-5aaa105ed563'
    const page = encodeURIComponent('https://neue-zukunft.org/konzerte.html')
    const res = await fetch(`https://core.service.elfsight.com/p/boot/?page=${page}&w=${widgetId}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)', 'Accept': 'application/json' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    const rawEvents = data?.data?.widgets?.[widgetId]?.data?.settings?.events || []
    const seen = new Set()

    for (const ev of rawEvents) {
      const date = ev.start?.date
      if (!date || date < today()) continue
      const title = (ev.name || '').trim()
      if (!title) continue
      if (seen.has(date + title)) continue
      seen.add(date + title)
      const time = parseTime(ev.start?.time)

      let description = ''
      if (ev.description) {
        // Blockelemente durch Leerzeichen ersetzen, damit Wörter beim Text-Extrahieren nicht zusammenkleben
        const spaced = ev.description.replace(/<\/(div|p)>|<br\s*\/?>/gi, ' ')
        description = cheerio.load(spaced).text().replace(/\s+/g, ' ').trim()
        if (description.length > 200) {
          const cut = description.lastIndexOf(' ', 200)
          description = description.slice(0, cut > 0 ? cut : 200).trim() + '…'
        }
      }

      const ticketAction = (ev.actions || []).find(a => a.link?.value)
      const ticketUrl = ticketAction?.link?.value || 'https://neue-zukunft.org/konzerte.html'

      events.push({
        title,
        date,
        time,
        locationId: 44,
        type: detectType(title, description),
        description,
        ticketUrl,
        spotifyUrl: '',
        source: 'neue-zukunft'
      })
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Neue Zukunft: ${e.message}`)
  }
  return events
}

async function scrapeRitterButzke() {
  console.log('📡 Ritter Butzke Berlin...')
  const events = []
  try {
    const res = await fetch('https://club.ritterbutzke.com/events', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const $ = cheerio.load(await res.text())
    const seen = new Set()
    const cards = []

    $('a.event-link').each((_, el) => {
      const card = $(el).closest('[class*="col-"]')
      const title = card.find('h2.text-center').first().text().trim()
      const dateText = card.find('.pt-1').first().text().trim()
      const calHref = card.find('a[href*="/calendarfile/"]').first().attr('href') || ''
      const eventHref = $(el).attr('href') || ''

      if (!title || !dateText) return
      // Datum: "21.08.26"
      const dateMatch = dateText.match(/(\d{2})\.(\d{2})\.(\d{2})/)
      if (!dateMatch) return
      const date = `20${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`
      if (date < today()) return
      const key = date + title
      if (seen.has(key)) return
      seen.add(key)
      cards.push({ title, date, calHref, eventHref })
    })

    // Uhrzeit steht nur in der ICS-Kalenderdatei jedes Events, nicht in der Übersicht
    await Promise.all(cards.map(async c => {
      c.time = '22:00'
      if (!c.calHref) return
      try {
        const icsUrl = c.calHref.startsWith('http') ? c.calHref : 'https://club.ritterbutzke.com' + c.calHref
        const r = await fetch(icsUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' } })
        if (!r.ok) return
        const timeMatch = (await r.text()).match(/DTSTART:\d{8}T(\d{2})(\d{2})/)
        if (timeMatch) c.time = `${timeMatch[1]}:${timeMatch[2]}`
      } catch {}
    }))

    for (const c of cards) {
      const ticketUrl = c.eventHref
        ? (c.eventHref.startsWith('http') ? c.eventHref : 'https://club.ritterbutzke.com' + c.eventHref)
        : 'https://club.ritterbutzke.com/events'
      events.push({
        title: c.title,
        date: c.date,
        time: c.time,
        locationId: 53,
        // Reiner House/Techno-Club - alle Termine sind Partys, unabhängig vom (meist nur
        // aus DJ-Namen bestehenden) Titel, daher hier fest statt über detectType()
        type: 'party',
        description: '',
        ticketUrl,
        spotifyUrl: '',
        source: 'ritterbutzke'
      })
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Ritter Butzke: ${e.message}`)
  }
  return events
}

// Max-Schmeling-Halle, Velodrom und UFO laufen über dasselbe TYPO3-t3events-System auf
// max-schmeling-halle.de, per eventLocations-Query-Param nach Venue filterbar
async function scrapeT3Events(url, locationId, source, venueLabel) {
  console.log(`📡 ${venueLabel}...`)
  const events = []
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const $ = cheerio.load(await res.text())
    const seen = new Set()

    $('a.ticketWrap').each((_, el) => {
      const title = ($(el).attr('data-headline') || '').trim()
      if (!title) return
      // Status "verlegt" (transfered, Ziel steht nur auf der Zielseite) und "verschoben" (postponed,
      // Eintrag behält das ALTE Datum, z.B. RIN 27.11.26 -> Columbiahalle 21.05.27) finden hier nicht statt
      if ($(el).find('.ticketSignal.transfered, .ticketSignal.postponed').length) return
      // Titel-Attribut endet auf ein ISO-Datum, z.B. "Nena Max-Schmeling-Halle 2026-10-02"
      const dateMatch = ($(el).attr('title') || '').match(/(\d{4}-\d{2}-\d{2})$/)
      if (!dateMatch) return
      const date = dateMatch[1]
      if (date < today()) return

      const timeMatch = $(el).find('.begin').first().text().match(/(\d{1,2}):(\d{2})/)
      const time = timeMatch ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}` : '20:00'

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      const href = $(el).attr('href') || ''
      const ticketUrl = href.startsWith('http') ? href : 'https://www.max-schmeling-halle.de' + href

      events.push({ title, date, time, locationId, type: detectType(title), description: '', ticketUrl, spotifyUrl: '', source })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ ${venueLabel}: ${e.message}`)
  }
  return events
}

async function scrapeMaxSchmelingHalle() {
  return scrapeT3Events(
    'https://www.max-schmeling-halle.de/events/?tx_t3events_eventlist%5BoverwriteDemand%5D%5BsearchWord%5D=&tx_t3events_eventlist%5BoverwriteDemand%5D%5BeventTypes%5D%5B%5D=concert',
    54, 'max-schmeling-halle', 'Max-Schmeling-Halle Berlin'
  )
}

async function scrapeVelodrom() {
  return scrapeT3Events(
    'https://www.max-schmeling-halle.de/events/?tx_t3events_eventlist%5BoverwriteDemand%5D%5BsearchWord%5D=&tx_t3events_eventlist%5BoverwriteDemand%5D%5BeventLocations%5D%5B%5D=5752&tx_t3events_eventlist%5BoverwriteDemand%5D%5BeventTypes%5D%5B%5D=concert',
    55, 'velodrom', 'Velodrom Berlin'
  )
}

async function scrapeUFO() {
  return scrapeT3Events(
    'https://www.max-schmeling-halle.de/events/?tx_t3events_eventlist%5BoverwriteDemand%5D%5BsearchWord%5D=&tx_t3events_eventlist%5BoverwriteDemand%5D%5BeventLocations%5D%5B%5D=6946&tx_t3events_eventlist%5BoverwriteDemand%5D%5BeventTypes%5D%5B%5D=concert',
    56, 'ufo', 'UFO Berlin'
  )
}

async function scrapeUberArena() {
  console.log('📡 Uber Arena Berlin...')
  const events = []
  try {
    const res = await fetch('https://www.uber-arena.de/en/events-tickets', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const $ = cheerio.load(await res.text())
    const seen = new Set()

    // Alle Kategorien (Concert, Basketball, Ice Hockey, ...) stehen schon im initial gelieferten
    // HTML, per data-categoryname clientseitig gefiltert - wir picken uns "concert" direkt raus
    $('div[data-categoryname="concert"]').each((_, el) => {
      const titleEl = $(el).find('h3.event-title a').first()
      const title = titleEl.text().trim()
      if (!title) return

      const day = $(el).find('.m-date__day').first().text().replace(/\D/g, '')
      const month = $(el).find('.m-date__month').first().text().replace(/\D/g, '')
      const year = $(el).find('.m-date__year').first().text().replace(/\D/g, '').slice(0, 4)
      if (!day || !month || !year) return
      const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
      if (date < today()) return

      const timeMatch = $(el).find('.m-date__hour').first().text().match(/(\d{1,2}):(\d{2})/)
      const time = timeMatch ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}` : '20:00'

      const key = date + title
      if (seen.has(key)) return
      seen.add(key)

      const ticketUrl = titleEl.attr('href') || 'https://www.uber-arena.de/en/events-tickets'
      events.push({ title, date, time, locationId: 57, type: detectType(title), description: '', ticketUrl, spotifyUrl: '', source: 'uberarena' })
    })

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Uber Arena: ${e.message}`)
  }
  return events
}

async function scrapeWaschhaus() {
  console.log('📡 Waschhaus Potsdam (JSON-API)...')
  const events = []
  try {
    // Die Seite lädt ihre Liste per JSON-RPC ("Zeig mir mehr!" = nächster offset). Direkt abfragen statt
    // Puppeteer: kein Warten auf JS/Klicks, die in langsamer CI-Umgebung nur 30 oder 0 Events lieferten.
    const post = async (offset) => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetch('https://www.waschhaus.de/theme_prime_waschhaus/events', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'call', params: { offset, limit: 30, type_ids: [], search: null, month: null, show_done: false, load_filters: false } }),
            signal: AbortSignal.timeout(30000)
          })
          if (!res.ok) throw new Error('HTTP ' + res.status)
          const json = await res.json()
          if (!json.result || !Array.isArray(json.result.events)) throw new Error('unerwartete Antwort')
          return json.result
        } catch (e) {
          if (attempt === 3) throw e
          await new Promise(r => setTimeout(r, 2000 * attempt))
        }
      }
    }
    const raw = []
    let offset = 0
    for (let page = 0; page < 40; page++) {
      const r = await post(offset)
      raw.push(...r.events)
      if (!r.has_more || !(r.next_offset > offset)) break
      offset = r.next_offset
    }

    const seen = new Set()
    for (const ev of raw) {
      // Einzelne kaputte Zeichen (unpaarige Surrogate) aus dem Titel entfernen, Emojis bleiben
      const title = String(ev.name || '').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').trim()
      if (!title || /abgesagt/i.test(title)) continue
      // date_begin kommt in UTC (date_tz = Europe/Berlin): in Berliner Zeit umrechnen (Sommer-/Winterzeit)
      const begin = new Date(String(ev.date_begin || '').replace(' ', 'T') + 'Z')
      if (isNaN(begin)) continue
      const date = begin.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })
      const time = begin.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' })
      if (date < today()) continue
      const key = date + title
      if (seen.has(key)) continue
      seen.add(key)

      const type = ev.event_type?.name
      const infoUrl = ev.url ? (ev.url.startsWith('http') ? ev.url : 'https://www.waschhaus.de' + ev.url) : 'https://www.waschhaus.de/veranstaltungen'
      const ticketUrl = (typeof ev.ticket_url === 'string' && ev.ticket_url) || infoUrl
      // Venue-eigene Kategorie hat Vorrang vor Titel-Raten, siehe Metropol/Kesselhaus
      const resolvedType = type === 'Konzert' ? 'konzert' : type === 'Party' ? 'party' : detectType(title)
      events.push({ title, date, time, locationId: 58, type: resolvedType, description: '', ticketUrl, spotifyUrl: '', source: 'waschhaus' })
    }

    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Waschhaus: ${e.message}`)
  }
  return events
}

async function scrapeRbbSendesaal() {
  console.log('📡 rbb Sendesaal...')
  const events = []
  try {
    const res = await fetch('https://www.rbb-online.de/unternehmen/service/veranstaltungen/Veranstaltungen.html', {
      headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    })
    const html = await res.text()
    const $ = cheerio.load(html)
    // Die Seite hat mehrere Tabs (Konzerte, Lesungen, Podcast & Talk, ...), alle als eigenes
    // <li> im selben <ul class="tab_content"> - in derselben Reihenfolge wie die Tab-Navigation.
    // Der erste (aktive) Tab ist "Konzerte" - nur daraus lesen, sonst rutschen auch Lesungen/
    // Talks aus den anderen Tabs mit rein.
    const konzerteTab = $('ul.tab_content > li').first()
    konzerteTab.find('article.manualteaser').each((_, el) => {
      const art = $(el)
      const [dateRaw, location] = art.find('time.onAirInfo').first().text().split('|').map(s => s.trim())
      const locText = (location || '').toLowerCase()
      // Nur Konzerte im Großen oder Kleinen Sendesaal - andere Räume im rbb-Gebäude (z.B.
      // "Studio 14 – Die rbb-Dachlounge") explizit ausgeschlossen (Nutzervorgabe).
      const locationId = locText.includes('großer sendesaal') ? 59 : locText.includes('kleiner sendesaal') ? 60 : null
      if (!locationId) return
      const title = art.find('.manualteasertitle').first().text().trim()
      if (!title || /abgesagt/i.test(title)) return
      const date = parseGermanDate(dateRaw)
      if (!date || date < today()) return
      const href = art.find('h3 a.termin').first().attr('href') || ''
      const ticketUrl = href ? (href.startsWith('http') ? href : 'https://www.rbb-online.de' + href) : 'https://www.rbb-online.de/unternehmen/service/veranstaltungen/Veranstaltungen.html'
      events.push({ title, date, time: '20:00', locationId, type: detectType(title), description: '', ticketUrl, spotifyUrl: '', source: 'rbb-sendesaal' })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ rbb Sendesaal: ${e.message}`)
  }
  return events
}

async function scrapeDunckerclub() {
  console.log('📡 Dunckerclub...')
  const events = []
  try {
    const res = await fetch('https://www.dunckerclub.de/start.html', { headers: { 'User-Agent': 'Mozilla/5.0 (konzert-app)' } })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    // Vergangene Abende bleiben als HTML-Kommentar auf der Seite stehen - cheerio ignoriert Kommentare.
    // Die Tabelle ist leicht kaputt (leeres <tr></tr> vor den <td>), deshalb über die Geschwister der Datumszelle lesen.
    const $ = cheerio.load(await res.text())
    const t0 = today()
    const seen = new Set()
    $('td.tabledate').each((_, el) => {
      const m = $(el).text().trim().match(/^(\d{1,2})\.(\d{1,2})\.$/)   // ohne Jahr, z.B. "13.11."
      if (!m) return
      const mmdd = `${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
      // Jahr ergänzen: das nächste Vorkommen ab heute (Programm reicht nur wenige Monate voraus)
      let date = `${t0.slice(0, 4)}-${mmdd}`
      if (Date.parse(t0) - Date.parse(date) > 90 * 864e5) date = `${+t0.slice(0, 4) + 1}-${mmdd}`   // vergangene Abende (nicht auskommentiert) fallen unten raus
      if (date < t0) return
      const ev = $(el).nextAll('td.tableevent').first()
      const name = ev.find('.eventname').first()
      name.find('br').replaceWith(' ')
      const title = name.text().replace(/\(\*\)|\*/g, '').replace(/\s+/g, ' ').replace(/^[-\s]+|[-\s]+$/g, '')
      if (!title || /abgesagt/i.test(title)) return
      const hm = $(el).nextAll('td.tabletime').first().text().match(/(\d{1,2})\s*h/)
      const time = hm ? hm[1].padStart(2, '0') + ':00' : '21:00'
      const fb = ev.find('a[href*="facebook.com/events"]').first().attr('href')
      const key = date + title
      if (seen.has(key)) return
      seen.add(key)
      events.push({
        title, date, time, locationId: 61,
        type: /live|konzert/i.test(title) ? 'konzert' : 'party',   // Dunckerclub = DJ-Abende, Live-Acts stehen im Titel
        description: '', ticketUrl: fb || 'https://www.dunckerclub.de/start.html', spotifyUrl: '', source: 'dunckerclub'
      })
    })
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Dunckerclub: ${e.message}`)
  }
  return events
}

async function scrapeKunstfabrikSchlot() {
  console.log('📡 Kunstfabrik Schlot...')
  const events = []
  try {
    const UA = { 'User-Agent': 'Mozilla/5.0 (konzert-app)' }
    const res = await fetch('https://kunstfabrik-schlot.de/programm/', { headers: UA, signal: AbortSignal.timeout(20000) })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const $ = cheerio.load(await res.text())
    const months = { jan:1, feb:2, mär:3, mar:3, apr:4, mai:5, jun:6, jul:7, aug:8, sep:9, okt:10, nov:11, dez:12 }
    const t0 = today()
    // Die Liste zeigt nur Tag/Monat (ohne Jahr, ohne Uhrzeit); Jahr und Beginn stehen auf der Detailseite
    const items = []
    $('.edgtf-el-item').each((_, el) => {
      const it = $(el)
      // Nur Links auf die Schlot-Domain übernehmen (die Seite liefert die URL, die wir gleich abrufen)
      let url = null
      try { const u = new URL(it.find('a.edgtf-el-item-link-outer').attr('href'), 'https://kunstfabrik-schlot.de/programm/'); if (u.protocol === 'https:' && u.hostname === 'kunstfabrik-schlot.de') url = u.href } catch {}
      const title = it.find('.edgtf-el-item-title').text().replace(/\s+/g, ' ').trim()
      const day = parseInt(it.find('.edgtf-el-item-day').text(), 10)
      const month = months[it.find('.edgtf-el-item-month').text().trim().toLowerCase().slice(0, 3)]
      if (!url || !title || !day || !month || /geschlossen|closed|abgesagt/i.test(title)) return
      let year = +t0.slice(0, 4)
      let date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      if (Date.parse(t0) - Date.parse(date) > 90 * 864e5) date = date.replace(/^\d{4}/, year + 1)
      items.push({ url, title, date })
    })
    // Detailseiten: "Datum: Dezember 17, 2026" und "Zeit: 21:00 Uhr" (je Seite ein Abruf, 6 parallel)
    const fullMonths = { januar:1, februar:2, märz:3, april:4, mai:5, juni:6, juli:7, august:8, september:9, oktober:10, november:11, dezember:12 }
    const detail = async (it) => {
      try {
        const r = await fetch(it.url, { headers: UA, signal: AbortSignal.timeout(20000) })
        if (!r.ok) return
        const d = cheerio.load(await r.text())
        const info = {}
        d('.offbeat-event-info-item').each((_, e) => {
          info[d(e).find('.offbeat-event-info-item-title').text().trim().replace(/:$/, '')] = d(e).find('.offbeat-event-info-item-desc').text().trim()
        })
        const dm = (info['Datum'] || '').match(/^(\p{L}+)\s+(\d{1,2}),\s*(\d{4})$/u)
        if (dm && fullMonths[dm[1].toLowerCase()]) it.date = `${dm[3]}-${String(fullMonths[dm[1].toLowerCase()]).padStart(2, '0')}-${dm[2].padStart(2, '0')}`
        const tm = (info['Zeit'] || '').match(/(\d{1,2})[:.](\d{2})/)
        if (tm) it.time = tm[1].padStart(2, '0') + ':' + tm[2]
      } catch {}
    }
    const todo = items.slice()
    await Promise.all(Array.from({ length: 6 }, async () => { while (todo.length) await detail(todo.shift()) }))
    const seen = new Set()
    for (const it of items) {
      if (it.date < t0 || seen.has(it.date + it.title)) continue
      seen.add(it.date + it.title)
      events.push({ title: it.title, date: it.date, time: it.time || '20:00', locationId: 62, type: detectType(it.title), description: '', ticketUrl: it.url, spotifyUrl: '', source: 'kunstfabrik-schlot' })
    }
    console.log(`  ✓ ${events.length} Events`)
  } catch(e) {
    console.log(`  ✗ Kunstfabrik Schlot: ${e.message}`)
  }
  return events
}

// ─── Hauptprogramm ───────────────────────────────────────────────────────────

async function main() {
  console.log('🎸 Konzert-App Scraper startet...\n')

  const results = await Promise.allSettled([
    scrapeConne(),
    scrapeWerk2(),
    scrapeLido(),
    scrapeSO36(),
    scrapeFestsaal(),
    scrapeTaeubchenthal(),
    scrapeFelsenkeller(),
    scrapeUTConnewitz(),   // NEU
    scrapeColumbiaTheater(),   // NEU
    scrapePrivatclub(),   // NEU
    scrapeAstra(),
    scrapeSchokoladen(),
    scrapeHornsErben(),
    scrapeUrbanSpree(),
    scrapeGretchen(),
    scrapeSupamolly(),
    scrapeKantine(),
    scrapeTempodrom(),
    scrapeHeimathafen(),
    scrapeBiNuu(),
    scrapeMikropol(),
    scrapeFrannz(),
    scrapeMonarch(),
    scrapeMadameClaude(),
    scrapeInselBerlin(),
    scrapeIlsesErika(),
    scrapeKesselhaus(),
    scrapeMetropol(),
    scrapeHuxleys(),
    scrapeColumbiahalle(),
    scrapeUberEatsMusicHall(),
    scrapeTrinity(),
    scrapeHole44(),
    scrapeBadehaus(),
    scrapeCassiopeia(),
    scrapeQuasimodo(),
    scrapeLark(),
    scrapeSlaughterhouse(),
    scrapePeterEdel(),
    scrapeTheaterImDelphi(),
    scrapeZigZag(),
    scrapeHolzmarkt(),
    scrapeMoritzbastei(),
    scrapeWildAtHeart(),
    scrapePrachtwerk(),
    scrapeTheaterDesWestens(),
    scrapeZitadelleSpandau(),
    scrapeMVBLeipzig(),
    scrapeNaTo(),
    scrapeNochBesserLeben(),
    scrapeNeuesSchauspiel(),
    scrapeNeueZukunft(),
    scrapeRitterButzke(),
    scrapeMaxSchmelingHalle(),
    scrapeVelodrom(),
    scrapeUFO(),
    scrapeUberArena(),
    scrapeWaschhaus(),
    scrapeRbbSendesaal(),
    scrapeDunckerclub(),
    scrapeKunstfabrikSchlot(),
  ])

  let allEvents = []
  for (const r of results) {
    if (r.status === 'fulfilled') allEvents = allEvents.concat(r.value)
  }

  // Venues die 0 Events lieferten: aus letztem Snapshot nachladen (CI-IP-Blockierung)
  // Trinity zählt nicht: es meldet einzelne Shows fremder Venues mit - sonst gälte ein Venue schon
  // als gescraped, wenn nur Trinity ein paar Events liefert, und das volle Programm käme nicht aus dem Snapshot
  const scrapedLocationIds = new Set(allEvents.filter(e => e.source !== 'trinity').map(e => e.locationId))
  const outPathForFallback = path.join(process.cwd(), 'public', 'events.json')
  let snapshotEvents = []
  try { snapshotEvents = JSON.parse(fs.readFileSync(outPathForFallback, 'utf-8')) } catch(e) {}
  if (snapshotEvents.length === 0) {
    // In CI: scraper läuft aus scraper/, also auch ../public/events.json prüfen
    try { snapshotEvents = JSON.parse(fs.readFileSync(path.join(process.cwd(), '..', 'public', 'events.json'), 'utf-8')) } catch(e) {}
  }
  const todayStr2 = new Date().toISOString().split('T')[0]
  // Gilt für ALLE Venues, die im letzten Snapshot Events hatten (früher nur eine feste Liste: ein
  // zufälliger Abruffehler ließ sonst z.B. Lido, Columbia Theater, Täubchenthal komplett leer ausgehen).
  // Nachteil: ein Venue, das wirklich nichts mehr anbietet, behält seine alten künftigen Events bis
  // zum nächsten erfolgreichen Lauf - sie laufen mit ihrem Datum von selbst ab.
  const fallbackLocationIds = [...new Set(snapshotEvents.map(e => e.locationId).filter(id => id != null))]
  for (const locId of fallbackLocationIds) {
    if (!scrapedLocationIds.has(locId)) {
      const cached = snapshotEvents.filter(e => e.locationId === locId && e.date >= todayStr2)
      if (cached.length > 0) {
        console.log(`  ⚠️  locationId ${locId}: 0 Events gescraped, nutze ${cached.length} gecachte Events aus letztem Snapshot`)
        allEvents = allEvents.concat(cached)
      }
    }
  }

  // Emojis am Rand der Titel entfernen, auch bei jedem Act eines "A + B"-Lineups
  allEvents = allEvents.map(e => ({ ...e, title: e.title.split(/(\s*\+\s*)/).map((part, i) => i % 2 ? part : stripEdgeEmoji(part)).join('') }))

  // Global abgesagte Events rausfiltern (Sicherheitsnetz für Scraper ohne eigene Prüfung).
  // Manche Venues markieren das im Titel stilisiert mit Leerzeichen zwischen jedem
  // Buchstaben ("+++ A B G E S A G T +++"), daher zusätzlich mit entfernten Leerzeichen
  // prüfen. Bewusst nur "abgesagt"/"cancelled", NICHT "verschoben"/"verlegt" - die
  // gehören oft zu weiterhin gültigen (nur umdatierten/umverlegten) Terminen.
  allEvents = allEvents.filter(e => {
    const compact = e.title.toLowerCase().replace(/\s+/g, '')
    return !(compact.includes('abgesagt') || compact.includes('cancelled') || compact.includes('canceled'))
  })

  // Auf eine andere Location verlegte Events am ALTEN Venue rausfiltern (Sicherheitsnetz für
  // Scraper ohne eigene Prüfung, z.B. "Trinity presents: PI'ERRE BOURNE // verlegt ins
  // Mikropol" wurde bisher weiter bei der alten Location (Gretchen) UND - falls die neue
  // Location eigenständig gescraped wird - zusätzlich dort angezeigt). Bewusst nur
  // "verlegt ins/nach/zu <Ort>" (Ortswechsel), NICHT "verlegt auf <Datum/Jahr>" (reine
  // Terminverschiebung, bleibt am selben Venue gültig, z.B. "VERLEGT AUF 2027").
  allEvents = allEvents.filter(e => !/verlegt\s+(ins|nach|zu)\s+\S/i.test(e.title))

  // Kein Konzert/Festival/Party: Vorträge, Werkstätten, Mitmachangebote, Plena, Seminare, Partei-Events.
  // Titel und Beschreibung (manche Venues schreiben die Kategorie nur dort hin, z. B. "Vortrag, Extra").
  // "Vortragskonzert" und "Songwerkstatt" (Konzertreihe) bleiben, daher Wortgrenze bzw. Lookbehind.
  const NOT_MUSIC = /\bvortrag\b|(?<!song)werkstatt|mitmach|\bplenum\b|podiumsdiskussion|\bpodium:|seminar|infoveranstaltung|\bdie linke\b|linksjugend|\b(spd|cdu|csu|fdp|afd|bsw)\b|bündnis\s*90|bündnisgrün|\bdie grünen\b|\bdie partei\b|ortsverband|kreisverband|parteitag/i
  // Treffer nur in der Beschreibung: gemischte Abende ("Podiumsdiskussion, Party") bleiben
  const MUSIC = /party|konzert|festival|\blive\b|\bdjs?\b/i
  allEvents = allEvents.filter(e => !NOT_MUSIC.test(e.title) && !(NOT_MUSIC.test(e.description || '') && e.type !== 'party' && !MUSIC.test(e.description)))

  // Viele Venue-Scraper setzen pauschal "konzert": Titel nochmal durch detectType, aber nur Richtung
  // "sonstige" (Varieté, Circus, Filmtour …). Konzert -> Party war zu ungenau (Konzerte mit DJ-Set danach).
  for (const e of allEvents) if (e.type === 'konzert' && detectType(e.title, '') === 'sonstige') e.type = 'sonstige'

  // Verlegungs-Hinweise aus den Listen (relocatedTo): Nennt irgendeine Quelle für Datum + Artist
  // ein Ziel-Venue, gilt nur der Eintrag dort - auch wenn das alte Venue selbst keinen Hinweis
  // zeigt (z.B. Mikropol listet KYLE ALESSANDRO weiter, nur Hole44 sagt "aus dem Mikropol in das
  // Hole44 verlegt"). Listet das Ziel-Venue die Show nicht selbst, wird der Eintrag umgehängt.
  // Zu kurze Kerne (Symbol-Titel) wie beim Dedup nie gruppieren - sonst würde ein Hinweis alle
  // kurztiteligen Events desselben Tages mitverschieben
  const relocationKey = e => { const c = coreTitle(e.title); return c.length >= 3 ? `${e.date}-${c}` : `unique-${e.locationId}-${e.title}` }
  const relocations = new Map(allEvents.filter(e => e.relocatedTo).map(e => [relocationKey(e), e.relocatedTo]))
  const atTarget = new Set(allEvents.filter(e => relocations.get(relocationKey(e)) === e.locationId).map(relocationKey))
  allEvents = allEvents.filter(e => {
    const to = relocations.get(relocationKey(e))
    delete e.relocatedTo
    if (!to || e.locationId === to) return true
    if (atTarget.has(relocationKey(e))) return false
    e.locationId = to
    atTarget.add(relocationKey(e))
    return true
  })

  // Trinity meldet Shows fremder Venues mit festem "20:00" und eigenem Ticket-Link mit - bei
  // Dubletten sollen die Daten des Venues selbst gewinnen, daher Trinity-Einträge nach hinten
  // (Array.sort ist stabil, die übrige Reihenfolge bleibt)
  allEvents.sort((a, b) => (a.source === 'trinity') - (b.source === 'trinity'))

  // Duplikate entfernen (gleicher Titel + Datum + Location)
  const seen = new Set()
  allEvents = allEvents.filter(e => {
    const key = `${e.locationId}-${e.date}-${slugify(e.title)}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  // Fuzzy-Duplikate entfernen: gleiches Datum + gleiche Location + Titel beginnt gleich
  // (z.B. "Enter Shikari" vs. "Enter Shikari +HOLDING ABSENCE +THE CALLOUS DAOBOYS") - passiert,
  // wenn dasselbe Konzert sowohl vom Venue selbst als auch von einem Promoter (z.B. Trinity, der
  // Shows an mehreren fremden Venues mitmeldet) gescraped wird, oft mit leicht abweichender Uhrzeit
  // (Einlass vs. Beginn) und unterschiedlich ausführlichem Titel (mit/ohne Support-Acts).
  function coreTitle(title) {
    return title
      .split(/\s*[+/]\s*|\s+feat\.?\s+|\s+ft\.?\s+|\s+w\/\s+|\s+support:?\s+|\s+special\s+guests?:?\s+|\s+mit\s+/i)[0]
      .toLowerCase()
      .replace(/[^a-z0-9äöüß]/g, '')
      .trim()
  }
  const dedupGroups = new Map()
  allEvents.forEach((e, i) => {
    const core = coreTitle(e.title)
    // Zu kurze/leere Kerne (z.B. reine Symbol-Titel) nicht gruppieren, sonst würden
    // unverwandte Events fälschlich zusammengeworfen
    const key = core.length >= 3 ? `${e.locationId}-${e.date}-${core}` : `unique-${i}`
    const existing = dedupGroups.get(key)
    if (!existing) dedupGroups.set(key, e)
    else if (e.title.length > existing.title.length) {
      // Der längere Titel (vollständigeres Lineup) gewinnt, aber Uhrzeit, Ticket-Link und Quelle
      // bleiben die des Venues, wenn der längere Eintrag von Trinity stammt
      dedupGroups.set(key, e.source === 'trinity' && existing.source !== 'trinity'
        ? { ...e, time: existing.time, ticketUrl: existing.ticketUrl, description: existing.description, source: existing.source }
        : e)
    }
  })
  allEvents = [...dedupGroups.values()]

  // Gleicher Artist am selben Tag an verschiedenen Locations = fast immer eine Verlegung, bei der
  // das alte Venue den Eintrag noch listet. Welche Seite stimmt, steht nur in den Venue-Texten
  // (je Venue anders formuliert) - hier nur warnen, die Quelle dann gezielt filtern.
  const sameDayGroups = new Map()
  for (const e of allEvents) {
    const core = coreTitle(e.title)
    if (core.length < 3) continue
    const key = `${e.date}-${core}`
    sameDayGroups.set(key, [...(sameDayGroups.get(key) || []), e])
  }
  for (const group of sameDayGroups.values()) {
    if (new Set(group.map(e => e.locationId)).size > 1) {
      console.log(`  ⚠️  Mögliche Verlegung: "${group[0].title}" am ${group[0].date} bei ${group.map(e => `${e.source}(${e.locationId})`).join(' + ')}`)
    }
  }

  // IDs vergeben
  function stableId(str) {
  const normalized = str.toLowerCase().replace(/[^a-z0-9]/g, '')
  let hash = 0
  for (let i = 0; i < normalized.length; i++) {
    hash = ((hash << 5) - hash) + normalized.charCodeAt(i)
    hash |= 0
  }
  return Math.abs(hash)
}

allEvents = allEvents.map(e => ({ id: stableId(e.date + '|' + e.title + '|' + e.locationId), ...e }))

  // Sortieren
  allEvents = allEvents.filter(e => e.date >= today())
  allEvents.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))
  // In Datei speichern
  const outPath = path.join(process.cwd(), 'public', 'events.json')
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  // Alte events.json laden um addedAt zu erhalten
  let oldEvents = []
  try { oldEvents = JSON.parse(fs.readFileSync(outPath, 'utf-8')) } catch(e) {}
  // Titel der alten Datei mit bereinigen, damit "addedAt" (NEW-Markierung) auch für Events mit früher
  // vorhandenem Emoji erhalten bleibt
  const cleanTitle = t => t.split(/(\s*\+\s*)/).map((part, i) => i % 2 ? part : stripEdgeEmoji(part)).join('')
  const oldMap = new Map(oldEvents.map(e => [e.date + '|' + cleanTitle(e.title) + '|' + e.locationId, e.addedAt]))
  const todayStr = new Date().toISOString().split('T')[0]
  allEvents = allEvents.map(e => ({
    ...e,
    addedAt: oldMap.get(e.date + '|' + e.title + '|' + e.locationId) || todayStr
  }))
  // Kurzinfo zum Hauptact (MusicBrainz/Wikipedia, Cache in band-cache.json); Fehler dort kosten nur die Kurzinfo
  try { await addBandInfo(allEvents) } catch (err) { console.log('  Band-Infos übersprungen:', err.message) }
  fs.writeFileSync(outPath, JSON.stringify(allEvents, null, 2), 'utf-8')
  console.log(`\n✅ Fertig! ${allEvents.length} Events gespeichert → public/events.json`)
}
main().catch(console.error)