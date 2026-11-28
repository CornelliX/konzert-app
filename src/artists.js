// Künstler-Erkennung aus Event-Titeln, gemeinsam genutzt von der App (src/app.js) und dem Scraper
// (scraper/scrape.js, Band-Kurzinfos für den Hauptact).

// Trennzeichen zwischen Hauptact und Support-Act(s)/Zusätzen in einem Lineup-Titel - von
// extractArtists() (bereinigte Künstlernamen für Spotify/Radar/History) und renderTitleHtml()
// (Fett/Mager-Darstellung bei unverändertem Original-Text) gemeinsam genutzt, damit beide
// Stellen konsistent erkennen, wo der Hauptact endet.
export const ACT_SEPARATOR_SOURCE = '\\s*\\+\\s*|\\s+feat\\.?\\s+|\\s+ft\\.?\\s+|\\s+w\\/\\s+|,?\\s*support:?\\s+|\\s+special\\s+guests?:?\\s+|\\s+mit\\s+'
const ACT_SEPARATOR_RE = new RegExp(ACT_SEPARATOR_SOURCE, 'i')

// Emojis (samt Variation Selector/Joiner/Flaggen) und Leerraum am Anfang/Ende eines Künstlernamens
// entfernen ("🔥 Band 🎶" -> "Band"); Emojis mitten im Namen bleiben. Bleibt nichts übrig, gilt das Original.
const EMOJI_CLASS = '\\p{Extended_Pictographic}\\p{Emoji_Modifier}\\u200d\\ufe0f\\u{1F1E6}-\\u{1F1FF}'
const EDGE_EMOJI_RE = new RegExp(`^[\\s${EMOJI_CLASS}]+|[\\s${EMOJI_CLASS}]+$`, 'gu')
export function stripEdgeEmoji(name) {
  const str = String(name ?? '')
  return str.replace(EDGE_EMOJI_RE, '') || str.trim()
}

// Platzhalter statt echter Künstlernamen ("Monad + tba.") - kein eigener Act
const ACT_PLACEHOLDER = /^(?:t\.?\s?b\.?\s?[acd]\.?|n\.?\s?n\.?|special\s+guests?|support|guests?|gäste|und\s+weitere|u\.?\s?a\.?|\.{2,}|…)$/i

// Erkennt mehrere im Titel genannte Künstler (Vorband + Hauptact etc.), z.B.
// "Enter Shikari + Holding Absence + The Callous Daoboys" -> 3 Namen. Bewusst kein Split
// an "/" (anders als spotifySearchUrl oben), da das echte Bandnamen wie "AC/DC" zerreißen
// würde - hier soll nur bei eindeutigen Mehrfach-Lineup-Trennern aufgesplittet werden.
export function extractArtists(title) {
  let core = String(title || '')
  const prefixMatch = core.match(/^.+?\s+(?:presents?|präsentiert|lädt\s+ein)\s*:\s*(.+)$/i)
  if (prefixMatch) core = prefixMatch[1]
  core = core.split(/\s+live\s+@|\s+-\s+im\s+anschluss/i)[0]
  const rawParts = core.split(ACT_SEPARATOR_RE)
  const seen = new Set()
  const artists = []
  for (const raw of rawParts) {
    const clean = stripEdgeEmoji(raw.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim().replace(/^special\s+guests?:?\s+/i, '').replace(/^[|\-–—]\s*/, '').replace(/\s*[|\-–—]\s*$/, ''))
    if (clean.length < 2 || /^\d+$/.test(clean) || ACT_PLACEHOLDER.test(clean) || seen.has(clean.toLowerCase())) continue
    seen.add(clean.toLowerCase())
    artists.push(clean)
  }
  return artists.length ? artists : [stripEdgeEmoji(title)]
}

// Der Scraper klassifiziert unbekannte Titel standardmäßig als "konzert" (z.B. Vorträge,
// Kulturabende ohne Musikbezug), wodurch der Spotify-Button fälschlich auftauchen kann.
// Bewusst konservativ/eng gehalten: breitere Begriffe wie "Fest", "Jubiläum", "Talk" wurden
// gegen echte Daten getestet und hätten legitime Konzerte fälschlich ausgeblendet (z.B.
// "Ritter Butzke Jubiläum w/ NTO", "J MAHON'S SPOOKFEST (DJ-Set)").
export function looksLikeNonMusicEvent(title) {
  return /\b(kultur|vortrag|lesung|führung|vernissage|finissage|podiumsdiskussion|buchpräsentation|buchvorstellung|filmvorführung)\b/i.test(title || '')
}
